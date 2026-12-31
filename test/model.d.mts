export function turn(blocks: ({ text: string } | { tool: string; input: object; id?: string } | { type: string; [key: string]: unknown })[], stop?: string): string;
