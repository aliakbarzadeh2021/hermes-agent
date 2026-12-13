import assert from 'node:assert/strict'

import { test, vi } from 'vitest'

import { createFirstRunSetupGate } from './first-run-setup-gate'
import {
  PoolLocalRemoteAppliedError,
  preparePooledLocalRuntime
} from './pool-local-runtime'
import { FirstRunSetupResetError } from './primary-backend-startup'

const bootstrapBackend = {
  activeRoot: '/tmp/hermes-home/hermes-agent',
  kind: 'bootstrap-needed',
  platform: 'win32'
}

test('pooled local dial waits for first-run continue before ensuring a bootstrap-needed runtime', async () => {
  const prompts: unknown[] = []
  const gate = createFirstRunSetupGate({
    promptChoice: backend => prompts.push(backend),
    stuckAfterMs: 0
  })
  const ensureRuntime = vi.fn(async backend => ({ ...backend, command: 'hermes' }))

  const pending = preparePooledLocalRuntime({
    resolveBackend: async () => bootstrapBackend,
    waitForDecision: backend => gate.wait(backend),
    ensureRuntime
  })

  await vi.waitFor(() => assert.equal(gate.hasWaiter(), true))
  assert.equal(ensureRuntime.mock.calls.length, 0)
  assert.deepEqual(prompts, [bootstrapBackend])

  gate.continueLocal()

  assert.deepEqual(await pending, { ...bootstrapBackend, command: 'hermes' })
  assert.deepEqual(ensureRuntime.mock.calls, [[bootstrapBackend]])
})

test('pooled local dial does not ensure when first-run applies a remote instead', async () => {
  const gate = createFirstRunSetupGate({ stuckAfterMs: 0 })
  const ensureRuntime = vi.fn(async backend => backend)

  const pending = preparePooledLocalRuntime({
    resolveBackend: async () => bootstrapBackend,
    waitForDecision: backend => gate.wait(backend),
    ensureRuntime
  })

  await vi.waitFor(() => assert.equal(gate.hasWaiter(), true))
  assert.equal(gate.abandonForRemoteApply(), true)

  await assert.rejects(pending, error => error instanceof PoolLocalRemoteAppliedError)
  assert.equal(ensureRuntime.mock.calls.length, 0)
})

test('pooled local dial surfaces a first-run reset without ensuring', async () => {
  const gate = createFirstRunSetupGate({ stuckAfterMs: 0 })
  const ensureRuntime = vi.fn(async backend => backend)

  const pending = preparePooledLocalRuntime({
    resolveBackend: async () => bootstrapBackend,
    waitForDecision: backend => gate.wait(backend),
    ensureRuntime
  })

  await vi.waitFor(() => assert.equal(gate.hasWaiter(), true))
  gate.resetForRetry()

  await assert.rejects(pending, error => error instanceof FirstRunSetupResetError)
  assert.equal(ensureRuntime.mock.calls.length, 0)
})

test('pooled local dial skips the gate when a runtime already resolves', async () => {
  const installed = { kind: 'command', command: 'hermes' }
  const promptChoice = vi.fn()
  const gate = createFirstRunSetupGate({ promptChoice, stuckAfterMs: 0 })
  const ensureRuntime = vi.fn(async backend => backend)

  assert.deepEqual(
    await preparePooledLocalRuntime({
      resolveBackend: async () => installed,
      waitForDecision: backend => gate.wait(backend),
      ensureRuntime
    }),
    installed
  )
  assert.equal(promptChoice.mock.calls.length, 0)
  assert.deepEqual(ensureRuntime.mock.calls, [[installed]])
})
