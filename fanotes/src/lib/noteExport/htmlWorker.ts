// Worker side of `htmlOffThread.ts`: the Markdown parse and the HTML render of a note export, off the window's thread.
// A long note takes seconds here (remark, rehype, KaTeX, React's static render); in the window that froze typing and
// drawing while the .fanote conversion rendered every note's preview (release review, beta.5).
// Only the DOM-free module: anything that touches `document` at load time stops the worker.
import { renderMarkdownBody, scanPreparedNote } from './htmlBody'

type Request =
  | { id: number; type: 'scan'; markdown: string; title: string } // already cleaned (prepareNoteMarkdown)
  | { id: number; type: 'body'; markdown: string; images: Array<[string, string]>; language: 'de' | 'en' }

self.onmessage = (event: MessageEvent<Request>) => {
  const request = event.data
  try {
    if (request.type === 'scan') self.postMessage({ id: request.id, scan: scanPreparedNote(request.markdown, request.title) })
    else self.postMessage({ id: request.id, body: renderMarkdownBody(request.markdown, new Map(request.images), request.language) })
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
}
