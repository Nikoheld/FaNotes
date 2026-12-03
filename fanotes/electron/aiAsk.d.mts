export type AskImage = { mediaType: 'image/png' | 'image/jpeg' | 'image/webp'; data: string; dataUrl: string }
export type AskSource = 'pdf' | 'note' | 'ink'
export type AskRequest = { text: string; question: string; image: AskImage | null; title: string; source: AskSource; context: string }

export const ASK_MAX_TEXT_CHARS: number
export const ASK_MAX_QUESTION_CHARS: number
export const ASK_MAX_IMAGE_BASE64: number
export const ASK_MAX_OUTPUT_TOKENS: number
export const ASK_IMAGE_TYPES: string[]
export const ASK_SYSTEM_PROMPT: string
export function parseAskImage(dataUrl: unknown): AskImage
export const ASK_MAX_CONTEXT_CHARS: number
export const ASK_LOCAL_CONTEXT_CHARS: number
export function askContextBudget(provider: string): number
export function askContextExcerpt(context: unknown, selection: unknown, maxChars?: number): string
export function validateAskRequest(payload: unknown, options?: { contextChars?: number }): AskRequest
export function buildAskPrompt(request: AskRequest): string
export function cleanAskAnswer(value: unknown): string
export function askUserContent(provider: string, prompt: string, image: AskImage | null): unknown
