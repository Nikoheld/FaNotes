type Parser = { parseFamd: (source: string) => { payload: unknown }; stripFamdPayload: (source: string) => string }
export declare const blockOf: (source: string | null | undefined, parser: Parser) => { text: string; shown: string; hidden: string } | null
export declare const textBesideBlock: (stored: string, text: string, parser: Parser) => string | null
export declare const blockGoes: (here: string, next: string | null, parser: Parser, compareUpTo?: number) => boolean
