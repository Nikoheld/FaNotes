// Icons of the toolbar items, the same ones the real toolbars draw (FormattingToolbar, DrawingBoard, PdfNoteView, App).
// The customize dialog uses them for its live preview; an id without an entry gets the generic icon.
import {
  Archive, Bold, BookOpen, Bot, Braces, Brush, CalendarDays, ChartSpline, Calculator, Clock, ClipboardCopy, Code, Columns2, Compass, Crosshair, Diameter,
  Download, Eraser, Files, FileText, FileInput, FileUp, FolderOpen, Hand, Heading, Highlighter, History, Italic, Lasso, LayoutGrid, Link2, List, ListChecks, ListCollapse,
  ListOrdered, ListTree, Maximize, Maximize2, Minus, MoveHorizontal, PaintBucket, PanelLeft, PanelRightOpen, PenLine, Pilcrow, Quote, RectangleEllipsis, Ruler, RotateCw,
  ScanSearch, Search, Shapes, TextCursorInput, Sigma, SquareArrowOutUpRight, SquareSplitHorizontal, Sparkles, Strikethrough, Subscript, Superscript, Table, Tag, Triangle, Type, Underline, SquareDashed,
  type LucideIcon,
} from 'lucide-react'
import type { ToolbarSurfaceId } from '../lib/toolbar/registry'

const ICONS: Record<ToolbarSurfaceId, Record<string, LucideIcon>> = {
  format: {
    heading: Heading, bold: Bold, italic: Italic, underline: Underline, strike: Strikethrough, highlight: Highlighter, inlineCode: Code, link: Link2,
    bulletList: List, numberedList: ListOrdered, checklist: ListChecks, quote: Quote, subscript: Subscript, superscript: Superscript, marks: Pilcrow,
    table: Table, mathBlock: Sigma, details: ListCollapse, codeBlock: Braces, horizontalRule: Minus, latex: Sigma,
  },
  main: {
    paper: FileText, tags: Tag, book: BookOpen, backup: Archive, linkStyles: Link2, linkPlace: Link2, textField: TextCursorInput, importSheet: FileUp, ai: Bot,
    fullscreen: Maximize, focusMode: Maximize2, outline: PanelRightOpen, insertDate: CalendarDays, insertDateTime: Clock, insertPdf: FileUp, insertNote: FileInput,
    toggleTask: ListChecks, duplicate: Files, wikiLink: Link2, export: Download, history: History, split: Columns2, popOut: SquareArrowOutUpRight, reveal: FolderOpen,
  },
  ink: {
    write: PenLine, draw: Brush, fill: PaintBucket, eraser: Eraser, lasso: Lasso, figures: Shapes, ruler: Ruler, textToHandwriting: Type,
    setSquare: Triangle, compass: Compass, graph: ChartSpline, midpoint: Diameter, laser: Crosshair, mathSolver: Calculator, mathChecker: ListChecks,
    convertArea: ScanSearch, convertPage: Sparkles, penOnly: Hand,
  },
  pdf: {
    search: Search, thumbs: PanelLeft, markSelection: Highlighter, sidePages: SquareSplitHorizontal, formFields: RectangleEllipsis, outline: ListTree, rotate: RotateCw,
    organize: LayoutGrid, copyLink: ClipboardCopy, fitWidth: MoveHorizontal, fitPage: Maximize2,
  },
}

export const toolbarItemIcon = (surface: ToolbarSurfaceId, id: string): LucideIcon => ICONS[surface]?.[id] ?? SquareDashed
