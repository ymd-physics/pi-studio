import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { historyRpcRuntime } from './desktop-history.mjs'

const policyKey = Symbol.for('pi-desktop.compaction-policy')

/** Runs after native extension loading, and again on every native reload. */
export function compactionPolicyOverride(bundledPath) {
  return (result) => {
    const bundled = result.extensions.find((extension) => extension.resolvedPath === resolve(bundledPath))
    if (!bundled) throw new Error(`Bundled compaction extension failed to load: ${bundledPath}`)
    const others = result.extensions.filter((extension) => extension !== bundled)
    if (others.some((extension) => !(extension.handlers instanceof Map))) {
      throw new Error('Installed Pi lacks native extension handler inspection')
    }
    globalThis[policyKey] = {
      externalCompaction: others.some((extension) => extension.handlers.has('session_before_compact')),
      externalReplay: others.some(
        (extension) =>
          extension.handlers.has('session_before_compact') &&
          extension.handlers.has('before_provider_request'),
      ),
    }
    return result
  }
}

/** Keep abort/queue recall authoritative across native asynchronous input preflight. */
export function bindCancellationFence(session) {
  let revision = 0, barrier = Promise.resolve()
  const pending = new Set()
  const abort = session.abort.bind(session)
  const clearQueue = session.clearQueue.bind(session)
  const invalidate = () => {
    revision++
    // New-generation input must not race a cancelled handler's late enqueue
    // and cleanup. Already accepted model runs do not block ordinary steering.
    barrier = Promise.all([...pending].filter(input => input.preparing).map(input => input.done))
  }
  session.abort = (...args) => { invalidate(); return abort(...args) }
  session.clearQueue = (...args) => { invalidate(); return clearQueue(...args) }
  for (const method of ['prompt', 'steer', 'followUp']) {
    const submit = session[method].bind(session)
    session[method] = async (...args) => {
      const submitted = revision, ready = barrier
      let finish, acknowledged = false
      const input = { preparing: true, done: new Promise(resolve => { finish = resolve }) }
      pending.add(input)
      try {
        await ready
        if (submitted !== revision) {
          if (method === 'prompt') { acknowledged = true; args[1]?.preflightResult?.('handled') }
          return method === 'prompt' ? undefined : 'handled'
        }
        if (method === 'prompt') {
          const options = args[1]
          args[1] = { ...options, preflightResult: (disposition) => {
            acknowledged = true
            if (submitted !== revision) {
              if (disposition === 'queued') clearQueue()
              if (disposition === 'started') {
                // Called after native run admission but BEFORE agent.prompt().
                // Set Pi's abort flag synchronously; awaiting idle here deadlocks.
                void abort().catch(error => console.error('Could not cancel superseded prompt:', error))
              }
            } else input.preparing = false
            options?.preflightResult?.(disposition)
          } }
        }
        const disposition = await submit(...args)
        if (method !== 'prompt' && submitted !== revision && disposition === 'queued') clearQueue()
        return disposition
      } catch (error) {
        if (submitted === revision || acknowledged) throw error
        // A cancelled auth/input check may reject after abort was acknowledged.
        // Consume that obsolete rejection instead of reporting a new failure.
        if (method === 'prompt') args[1]?.preflightResult?.('handled')
        else clearQueue()
        return method === 'prompt' ? undefined : 'handled'
      } finally {
        pending.delete(input)
        finish()
      }
    }
  }
}

export async function startDesktopRpc(sdkPath, sessionFile) {
  if (!sdkPath || !sessionFile) throw new Error('Expected installed Pi SDK path and session file')
  const dist = dirname(resolve(sdkPath))
  // Embedding changes argv[1] from Pi's CLI to this bridge. Use the plugin's
  // documented host-discovery contract, before extensions cache their SDK root.
  // Never inherit a different parent's installation or resolve another Pi on PATH.
  process.env.PI_SUBAGENTS_PI_CODING_AGENT_PACKAGE_ROOT = dirname(dist)
  process.env.PI_PACKAGE_DIR = dirname(dist)
  const load = (relative) => import(pathToFileURL(join(dist, relative)).href)
  const sdk = await import(pathToFileURL(resolve(sdkPath)).href)
  for (const name of [
    'createAgentSessionServices',
    'createAgentSessionFromServices',
    'createAgentSessionRuntime',
    'getAgentDir',
  ]) {
    if (typeof sdk[name] !== 'function') throw new Error(`Installed Pi lacks native API ${name}`)
  }
  const [{ runRpcMode }, { builtInExtensions }, { takeOverStdout }, http, { resolveModelScope }] =
    await Promise.all([
      load('modes/rpc/rpc-mode.js'),
      load('extensions/index.js'),
      load('core/output-guard.js'),
      load('core/http-dispatcher.js'),
      load('core/model-resolver.js'),
    ])
  if (typeof runRpcMode !== 'function' || !Array.isArray(builtInExtensions)) {
    throw new Error('Installed Pi lacks native RPC or built-in extension factories')
  }
  takeOverStdout()
  const resources = dirname(fileURLToPath(import.meta.url))
  const bundledPath = join(resources, 'codex-compaction/index.ts')
  const agentDir = sdk.getAgentDir()
  const sessionManager = sdk.SessionManager.open(sessionFile)
  const createRuntime = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: true })
    http.applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy)
    http.configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs())
    const services = await sdk.createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      modelRuntimeSignal: AbortSignal.timeout(15_000),
      resourceLoaderOptions: {
        additionalExtensionPaths: [join(resources, 'desktop-session-guard.mjs'), bundledPath],
        extensionFactories: builtInExtensions,
        extensionsOverride: compactionPolicyOverride(bundledPath),
      },
    })
    const extensions = services.resourceLoader.getExtensions()
    const diagnostics = [
      ...services.diagnostics,
      ...extensions.errors.map(({ path, error }) => ({
        type: 'error',
        message: `Failed to load extension "${path}": ${error}`,
      })),
      ...(extensions.warnings ?? []).map(({ path, warning }) => ({
        type: 'warning',
        message: `${path}: ${warning}`,
      })),
    ]
    for (const diagnostic of diagnostics) console.error(`${diagnostic.type}: ${diagnostic.message}`)
    // Like the native CLI, report individual resource failures without disabling the
    // remaining extensions. The required bundled bridge is checked by the override.
    const patterns = settingsManager.getEnabledModels()
    const scopedModels = patterns?.length
      ? await resolveModelScope(patterns, services.modelRuntime, { signal: AbortSignal.timeout(15_000) })
      : []
    const created = await sdk.createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
      scopedModels,
    })
    bindCancellationFence(created.session)
    return { ...created, services, diagnostics }
  }
  const runtime = await sdk.createAgentSessionRuntime(createRuntime, {
    cwd: sessionManager.getCwd(),
    agentDir,
    sessionManager,
  })
  await runRpcMode(historyRpcRuntime(runtime))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startDesktopRpc(process.argv[2], process.argv[3]).catch((error) => {
    console.error(
      `Pi Studio native RPC startup failed: ${error?.stack || error}. Update or repair the installed Pi; no fallback agent was started.`,
    )
    process.exit(1)
  })
}
