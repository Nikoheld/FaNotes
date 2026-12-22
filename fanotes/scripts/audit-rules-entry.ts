// Source of electron/audit/rules.bundle.cjs (built by scripts/build-audit-rules.mjs): what the app takes for a link, a
// picture and a conflict copy, so the audit judges a vault by the same rules.
export { MARKDOWN_LINK, WIKI_LINK_PATTERN, parseHyperlink, resolveNoteLinkPath, wikiLinkHref } from '../src/lib/hyperlinks'
export { maskMarkdownCode } from '../src/lib/markdownCode'
export { imageCandidates, isLocalImageSource } from '../src/lib/noteImagePaths'
export { parseConflictCopyPath } from '../src/lib/sync/conflictNames'
export { pathIsSyncExcluded, syncPrefixesFromSetting } from '../src/lib/sync/folderSync'
