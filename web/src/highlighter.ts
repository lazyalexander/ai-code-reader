import { shikiToMonaco } from '@shikijs/monaco';
import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createOnigurumaEngine } from 'shiki/engine/oniguruma';
import { bundledLanguages, type BundledLanguage } from 'shiki/langs';
import type { ThemeRegistration } from 'shiki/types';
import type * as Monaco from 'monaco-editor';

export const THEME_TOKYO_SLATE = 'gloss-tokyo-slate';
export const THEME_PARCHMENT_LIGHT = 'gloss-parchment-light';

export const glossTokyoSlateTheme: ThemeRegistration = {
  name: THEME_TOKYO_SLATE,
  type: 'dark',
  colors: {
    'editor.background': '#0f111a',
    'editor.foreground': '#edf2ff',
    'editorGutter.background': '#111420',
    'editorLineNumber.foreground': '#68769c',
    'editorLineNumber.activeForeground': '#99bfff',
    'editor.lineHighlightBackground': '#171b29',
    'editor.lineHighlightBorder': '#283047',
    'editor.selectionBackground': '#7aa2f744',
    'editor.inactiveSelectionBackground': '#7aa2f728',
    'editorCursor.foreground': '#8ab4ff',
    'editorIndentGuide.background1': '#22283d',
    'editorIndentGuide.activeBackground1': '#8ab4ff88',
    'editorWidget.background': '#151824',
    'editorWidget.border': '#3a4466',
    'editorHoverWidget.background': '#151824',
    'editorHoverWidget.border': '#8ab4ff77',
    'minimap.background': '#0f111a',
  },
  tokenColors: [
    // 1. Comments & Doc Comments
    {
      scope: ['comment', 'punctuation.definition.comment'],
      settings: { foreground: '#7c8cb2', fontStyle: 'italic' },
    },
    {
      scope: ['comment.line.documentation', 'comment.block.documentation', 'string.quoted.docstring'],
      settings: { foreground: '#8fa4d4', fontStyle: 'italic' },
    },
    // 2. Control Flow Keywords (if, else, match, return, await, for, while, try)
    {
      scope: [
        'keyword.control',
        'keyword.control.flow',
        'keyword.operator.logical',
        'keyword.operator.expression',
      ],
      settings: { foreground: '#ff7aa2' },
    },
    // 3. Declaration & Storage Keywords (use, fn, pub, struct, def, class, import, async)
    {
      scope: [
        'keyword',
        'keyword.other',
        'keyword.declaration',
        'storage',
        'storage.type',
        'storage.modifier',
      ],
      settings: { foreground: '#c099ff' },
    },
    // 4. Types, Structs, Classes, Traits, Enums & Semantic Type Tokens
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'entity.name.struct',
        'entity.name.enum',
        'entity.name.trait',
        'entity.other.inherited-class',
        'support.type',
        'support.class',
        'storage.type.primitive',
        'storage.type.built-in',
        'type',
        'class',
        'struct',
        'enum',
        'interface',
        'typeParameter',
      ],
      settings: { foreground: '#2ee6d6' },
    },
    // 5. Functions & Method Declarations / Calls
    {
      scope: [
        'entity.name.function',
        'entity.name.function.method',
        'meta.function-call entity.name.function',
        'meta.function-call.generic',
        'support.function',
        'function',
        'method',
      ],
      settings: { foreground: '#79b8ff' },
    },
    // 6. Namespaces, Modules, Crates & Package Paths
    {
      scope: [
        'entity.name.namespace',
        'entity.name.module',
        'entity.name.type.module',
        'support.module',
        'namespace',
      ],
      settings: { foreground: '#a5b8ff' },
    },
    // 7. Macros, Decorators & Attributes
    {
      scope: [
        'entity.name.function.macro',
        'support.macro',
        'meta.attribute',
        'entity.name.tag.decorator',
        'punctuation.definition.decorator',
        'meta.decorator',
        'macro',
      ],
      settings: { foreground: '#ffb454' },
    },
    // 8. Constants & Enum Members
    {
      scope: [
        'constant.other',
        'variable.other.constant',
        'variable.other.enummember',
        'support.constant',
        'enumMember',
        'variable.readonly',
      ],
      settings: { foreground: '#ff966c' },
    },
    // 9. Language Builtins (self, cls, crate, super, true, false, None) & Parameters
    {
      scope: [
        'variable.language',
        'variable.language.self',
        'variable.language.this',
        'variable.language.special',
        'variable.parameter',
        'parameter',
      ],
      settings: { foreground: '#f79cb5', fontStyle: 'italic' },
    },
    // 10. Fields, Properties & Attributes
    {
      scope: [
        'variable.other.property',
        'variable.other.member',
        'variable.other.object.property',
        'entity.other.attribute-name',
        'property',
      ],
      settings: { foreground: '#8ce0f5' },
    },
    // 11. Numbers & Numeric/Language Literals
    {
      scope: ['constant.numeric', 'constant.language'],
      settings: { foreground: '#f5c97a' },
    },
    // 12. Strings, Regex & Escapes
    {
      scope: ['string', 'string.quoted'],
      settings: { foreground: '#9ee670' },
    },
    {
      scope: ['constant.character.escape', 'string.regexp', 'punctuation.definition.template-expression'],
      settings: { foreground: '#56d4dd' },
    },
    // 13. Operators & Punctuation
    {
      scope: ['keyword.operator', 'punctuation.accessor', 'punctuation.separator.namespace'],
      settings: { foreground: '#89ddff' },
    },
    {
      scope: ['punctuation', 'meta.brace', 'delimiter'],
      settings: { foreground: '#95a5c6' },
    },
    // 14. Variables & Identifiers
    {
      scope: ['variable', 'identifier', 'source'],
      settings: { foreground: '#edf2ff' },
    },
    // 15. Markdown / Config Keys
    {
      scope: ['markup.heading', 'entity.name.section'],
      settings: { foreground: '#79b8ff', fontStyle: 'bold' },
    },
    {
      scope: ['support.type.property-name', 'entity.name.tag'],
      settings: { foreground: '#7be8d6' },
    },
  ],
};

export const glossParchmentLightTheme: ThemeRegistration = {
  name: THEME_PARCHMENT_LIGHT,
  type: 'light',
  colors: {
    'editor.background': '#f4f1ea',
    'editor.foreground': '#11141c',
    'editorGutter.background': '#efeae0',
    'editorLineNumber.foreground': '#647084',
    'editorLineNumber.activeForeground': '#1854cc',
    'editor.lineHighlightBackground': '#eae4d7',
    'editor.lineHighlightBorder': '#d4cbb8',
    'editor.selectionBackground': '#1854cc33',
    'editor.inactiveSelectionBackground': '#1854cc1c',
    'editorCursor.foreground': '#1854cc',
    'editorIndentGuide.background1': '#dcd5c5',
    'editorIndentGuide.activeBackground1': '#1854cc77',
    'editorWidget.background': '#fbf9f4',
    'editorWidget.border': '#c2baa8',
    'editorHoverWidget.background': '#fbf9f4',
    'editorHoverWidget.border': '#1854cc66',
    'minimap.background': '#f4f1ea',
  },
  tokenColors: [
    // 1. Comments & Doc Comments
    {
      scope: ['comment', 'punctuation.definition.comment'],
      settings: { foreground: '#525e73', fontStyle: 'italic' },
    },
    {
      scope: ['comment.line.documentation', 'comment.block.documentation', 'string.quoted.docstring'],
      settings: { foreground: '#3f4b61', fontStyle: 'italic' },
    },
    // 2. Control Flow Keywords
    {
      scope: [
        'keyword.control',
        'keyword.control.flow',
        'keyword.operator.logical',
        'keyword.operator.expression',
      ],
      settings: { foreground: '#c81e5a' },
    },
    // 3. Declaration & Storage Keywords
    {
      scope: [
        'keyword',
        'keyword.other',
        'keyword.declaration',
        'storage',
        'storage.type',
        'storage.modifier',
      ],
      settings: { foreground: '#6e22d4' },
    },
    // 4. Types, Structs, Classes, Traits
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'entity.name.struct',
        'entity.name.enum',
        'entity.name.trait',
        'entity.other.inherited-class',
        'support.type',
        'support.class',
        'storage.type.primitive',
        'storage.type.built-in',
        'type',
        'class',
        'struct',
        'enum',
        'interface',
        'typeParameter',
      ],
      settings: { foreground: '#0b7285' },
    },
    // 5. Functions & Methods
    {
      scope: [
        'entity.name.function',
        'entity.name.function.method',
        'meta.function-call entity.name.function',
        'meta.function-call.generic',
        'support.function',
        'function',
        'method',
      ],
      settings: { foreground: '#164bc7' },
    },
    // 6. Namespaces, Modules, Crates
    {
      scope: [
        'entity.name.namespace',
        'entity.name.module',
        'entity.name.type.module',
        'support.module',
        'namespace',
      ],
      settings: { foreground: '#3b4fa8' },
    },
    // 7. Macros, Decorators & Attributes
    {
      scope: [
        'entity.name.function.macro',
        'support.macro',
        'meta.attribute',
        'entity.name.tag.decorator',
        'punctuation.definition.decorator',
        'meta.decorator',
        'macro',
      ],
      settings: { foreground: '#b44d07' },
    },
    // 8. Constants & Enum Members
    {
      scope: [
        'constant.other',
        'variable.other.constant',
        'variable.other.enummember',
        'support.constant',
        'enumMember',
        'variable.readonly',
      ],
      settings: { foreground: '#9f3a00' },
    },
    // 9. Language Builtins & Parameters
    {
      scope: [
        'variable.language',
        'variable.language.self',
        'variable.language.this',
        'variable.language.special',
        'variable.parameter',
        'parameter',
      ],
      settings: { foreground: '#a61b4d', fontStyle: 'italic' },
    },
    // 10. Fields & Properties
    {
      scope: [
        'variable.other.property',
        'variable.other.member',
        'variable.other.object.property',
        'entity.other.attribute-name',
        'property',
      ],
      settings: { foreground: '#115e59' },
    },
    // 11. Numbers & Language Literals
    {
      scope: ['constant.numeric', 'constant.language'],
      settings: { foreground: '#9c5400' },
    },
    // 12. Strings & Escapes
    {
      scope: ['string', 'string.quoted'],
      settings: { foreground: '#146c2e' },
    },
    {
      scope: ['constant.character.escape', 'string.regexp', 'punctuation.definition.template-expression'],
      settings: { foreground: '#0b7285' },
    },
    // 13. Operators & Punctuation
    {
      scope: ['keyword.operator', 'punctuation.accessor', 'punctuation.separator.namespace'],
      settings: { foreground: '#1d4ed8' },
    },
    {
      scope: ['punctuation', 'meta.brace', 'delimiter'],
      settings: { foreground: '#475569' },
    },
    // 14. Variables & Identifiers
    {
      scope: ['variable', 'identifier', 'source'],
      settings: { foreground: '#11141c' },
    },
    // 15. Markdown / Config Keys
    {
      scope: ['markup.heading', 'entity.name.section'],
      settings: { foreground: '#164bc7', fontStyle: 'bold' },
    },
    {
      scope: ['support.type.property-name', 'entity.name.tag'],
      settings: { foreground: '#0b7285' },
    },
  ],
};

const CORE_LANGS: BundledLanguage[] = [
  'rust',
  'python',
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'cpp',
  'c',
  'go',
  'json',
  'markdown',
  'yaml',
  'toml',
  'bash',
  'sql',
  'css',
  'html',
];

const MONACO_TO_SHIKI_LANG: Record<string, BundledLanguage> = {
  shell: 'bash',
  plaintext: 'markdown',
};

let initPromise: Promise<{ instance: HighlighterCore; justAttached: boolean }> | null = null;
let loadedShikiInstance: HighlighterCore | null = null;
const loadingLangs = new Map<string, Promise<boolean>>();
const attachedLanguages = new Set<string>();
let shikiAttached = false;

export function mapMonacoToShikiLang(langId: string): BundledLanguage | null {
  const mapped = MONACO_TO_SHIKI_LANG[langId] ?? langId;
  if (mapped in bundledLanguages) {
    return mapped as BundledLanguage;
  }
  return null;
}

export async function ensureMonacoShiki(
  monacoNs: typeof Monaco,
  initialTheme: string
): Promise<boolean> {
  if (!initPromise) {
    initPromise = (async () => {
      const highlighter = await createHighlighterCore({
        themes: [glossTokyoSlateTheme, glossParchmentLightTheme],
        langs: CORE_LANGS.map((id) => bundledLanguages[id]),
        engine: createOnigurumaEngine(() => import('shiki/wasm')),
      });

      const knownMonacoIds = new Set(monacoNs.languages.getLanguages().map((l) => l.id));
      for (const langId of CORE_LANGS) {
        if (!knownMonacoIds.has(langId)) {
          monacoNs.languages.register({ id: langId });
          knownMonacoIds.add(langId);
        }
        attachedLanguages.add(langId);
      }

      if (!shikiAttached) {
        shikiToMonaco(highlighter, monacoNs);
        shikiAttached = true;
      }
      loadedShikiInstance = highlighter;
      monacoNs.editor.setTheme(initialTheme);
      return { instance: highlighter, justAttached: true };
    })();
  }

  const res = await initPromise;
  if (res.justAttached) {
    res.justAttached = false;
    return true;
  }
  return false;
}

export async function ensureShikiLanguage(
  monacoNs: typeof Monaco,
  monacoLangId: string
): Promise<boolean> {
  const shikiLang = mapMonacoToShikiLang(monacoLangId);
  if (!shikiLang) return false;

  const highlighter = loadedShikiInstance;
  if (!highlighter) return false;

  if (attachedLanguages.has(shikiLang)) return false;

  let pending = loadingLangs.get(shikiLang);
  if (!pending) {
    pending = (async () => {
      await highlighter.loadLanguage(bundledLanguages[shikiLang]);
      const known = new Set(monacoNs.languages.getLanguages().map((l) => l.id));
      if (!known.has(shikiLang)) {
        monacoNs.languages.register({ id: shikiLang });
      }
      shikiToMonaco(highlighter, monacoNs);
      attachedLanguages.add(shikiLang);
      return true;
    })();
    loadingLangs.set(shikiLang, pending);
  }

  return pending;
}
