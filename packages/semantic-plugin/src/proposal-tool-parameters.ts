export const rationaleParameter = {
  type: 'string', required: true, description: 'Why this change should be made.',
} as const;

export const evidenceParameter = {
  type: 'array', description: 'Available evidence for this candidate. Omit if unavailable.',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      source: {
        type: 'string', required: true,
        enum: ['ddl', 'documentation', 'data_owner', 'query_log', 'agent_inference', 'ticket', 'other'],
      },
      detail: { type: 'string', description: 'What the evidence supports.' },
      locator: { type: 'string', description: 'Where to find the evidence.' },
    },
  },
} as const;
