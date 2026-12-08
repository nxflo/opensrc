export type AgentHarnessToolMode = 'read_only' | 'definition' | 'none'

export const DEFAULT_AGENT_HARNESS_BUDGET_USD = 0.25

export function buildHarnessedAgentPrompt(input: {
  taskId: string
  taskName: string
  prompt: string
  toolMode: AgentHarnessToolMode
  expectedOutput?: string
  sharedContext?: string
}): string {
  const parts = [
    '## Harness Contract',
    `Task id: ${input.taskId}`,
    `Task name: ${input.taskName}`,
    `Tool mode: ${input.toolMode}`,
    'You are a bounded sub-agent inside an orchestrated task path.',
    'Complete only this task and return the requested artifact or finding.',
  ]

  if (input.toolMode === 'definition') {
    // Write-authorized dispatch: the orchestrator's oracle write_confirmation
    // gate has already cleared the user's intent. Specialist must EXECUTE, not
    // propose. The previous always-read-only contract told every specialist
    // to "return proposed actions for the orchestrator to review" — which
    // contradicted the WRITE AUTHORIZATION preamble injected at agentRunner.ts
    // when confirmedWrite=true and caused opsEngineer (and others) to return
    // plans instead of firing tool calls. This branch resolves the
    // contradiction in favor of executing.
    parts.push(
      '**Execute the requested writes directly with your tools.** The orchestrator has confirmed write authority for this task; the user has approved the action via the oracle write_confirmation gate (recorded server-side).',
      'Do NOT generate a plan or step-by-step instructions for the user. Do NOT propose actions for the orchestrator to review — that already happened. Call your tools (create / update / publish / send / save) and complete the task in this turn.',
      'Use your READ tools (list / get / status) to gather any IDs or context you need to construct write payloads. Do NOT ask the user for information your read tools can fetch.',
      'You may still call other agents or skills if the task genuinely requires another specialist, but prefer executing within your own tool surface first.',
    )
  } else {
    parts.push(
      'Do not spawn other agents, run skills, publish, save, send, mutate external systems, or claim final execution.',
      'If the task asks for a write/save/send/deploy, return the exact proposed action for the orchestrator to review.',
    )
  }

  parts.push('Use dependency/shared context as input, not as permission to broaden scope.')

  if (input.expectedOutput?.trim()) {
    parts.push(`Expected output: ${input.expectedOutput.trim()}`)
  }

  parts.push('', '## Task', input.prompt)
  if (input.sharedContext) parts.push('', input.sharedContext)
  return parts.join('\n')
}
