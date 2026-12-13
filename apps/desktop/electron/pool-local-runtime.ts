import type { FirstRunSetupDecision } from './first-run-setup-gate'
import { FirstRunSetupResetError } from './primary-backend-startup'

/**
 * Forced-local / pooled local dials mirror primary local ensure without the
 * boot overlay, but they still hit `bootstrap-needed` when no usable local
 * runtime resolves (including when `HERMES_DESKTOP_IGNORE_EXISTING=1` skips
 * installed runtimes). Primary startup gates that sentinel through first-run
 * setup; pool dials used to call `ensureRuntime` directly, so on Windows
 * packaged the recovery path handed off to `hermes-setup --update` and never
 * offered connect-or-install (#169082).
 *
 * Gate every pooled local ensure the same way: wait for the first-run
 * decision, then ensure. A remote Apply during this wait cannot satisfy a
 * force-local dial — the caller forgets the pool entry.
 */
export class PoolLocalRemoteAppliedError extends Error {
  readonly poolLocalRemoteApplied = true

  constructor() {
    super('First-run setup chose a remote gateway while dialing this device.')
    this.name = 'PoolLocalRemoteAppliedError'
  }
}

export async function preparePooledLocalRuntime<Backend, RuntimeBackend>({
  resolveBackend,
  waitForDecision,
  ensureRuntime
}: {
  resolveBackend: () => Promise<Backend>
  waitForDecision: (backend: Backend) => Promise<FirstRunSetupDecision>
  ensureRuntime: (backend: Backend) => Promise<RuntimeBackend>
}): Promise<RuntimeBackend> {
  const backend = await resolveBackend()
  const decision = await waitForDecision(backend)

  if (decision === 'remote-applied') {
    throw new PoolLocalRemoteAppliedError()
  }

  if (decision === 'reset') {
    throw new FirstRunSetupResetError()
  }

  return ensureRuntime(backend)
}
