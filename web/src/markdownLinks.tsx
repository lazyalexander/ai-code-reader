import { createContext, type ReactNode, useContext } from 'react';
import { isMarkdownBlockCode } from './helpers';
import { useI18n } from './i18n';

export interface SymbolAnchor {
  filePath: string;
  line?: number;
}

export interface MarkdownJumpContextValue {
  qaId?: string;
  rootPath?: string;
  anchors?: SymbolAnchor[];
  onJumpFile: (filePath: string, line?: number, sourceQaId?: string) => void;
  onJumpSymbol?: (symbol: string, anchors: SymbolAnchor[], sourceQaId?: string) => void;
}

export const MarkdownJumpContext = createContext<MarkdownJumpContextValue>({
  onJumpFile: () => {},
});

const InsideLinkContext = createContext(false);

const FILE_LINE_RE =
  /^([a-zA-Z0-9_.\-/]+\.(?:pyi?|tsx?|jsx?|rs|go|cpp|cc|cxx|cu|cuh|c|hpp|h|md|json|ya?ml|toml|sql|css|html|sh))(?::L?(\d+)(?:-\d+)?)?$/;

const SYMBOL_EXPR_RE = /^[A-Za-z_][A-Za-z0-9_.]*(?:\([^()\n]*\))?$/;

const SKIP_SYMBOLS = new Set([
  'True',
  'False',
  'None',
  'null',
  'undefined',
  'NaN',
  'self',
  'cls',
  'int',
  'str',
  'bool',
  'list',
  'dict',
  'float',
  'tuple',
  'set',
  'Any',
  'Optional',
  'Union',
  'List',
  'Dict',
  'Tuple',
  'Set',
  'return',
  'await',
  'async',
  'def',
  'class',
  'import',
  'from',
]);

export function allowFileUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (/^file:\/\//i.test(trimmed)) return trimmed;
  if (/^(https?:|mailto:|#)/i.test(trimmed)) return trimmed;
  return '';
}

export function parseFileRef(text: string): { filePath: string; line?: number } | null {
  const trimmed = text.trim();
  const m = trimmed.match(FILE_LINE_RE);
  if (!m) return null;
  if (!m[1].includes('/') && !m[2]) return null;
  return { filePath: m[1], line: m[2] ? Number(m[2]) : undefined };
}

export function parseFileUrl(
  rawUrl: string,
  rootPath?: string
): { filePath: string; line?: number } | null {
  const trimmed = rawUrl.trim();
  if (!/^file:\/\//i.test(trimmed)) return null;
  let pathPart = trimmed.replace(/^file:\/\//i, '');
  let line: number | undefined;
  const hashIdx = pathPart.indexOf('#');
  if (hashIdx >= 0) {
    const hash = pathPart.slice(hashIdx + 1);
    pathPart = pathPart.slice(0, hashIdx);
    const lm = hash.match(/^L?(\d+)/i);
    if (lm) line = Number(lm[1]);
  }
  const lineColonMatch = pathPart.match(/:(\d+)(?:-\d+)?$/);
  if (lineColonMatch) {
    line = line ?? Number(lineColonMatch[1]);
    pathPart = pathPart.slice(0, -lineColonMatch[0].length);
  }
  try {
    pathPart = decodeURIComponent(pathPart);
  } catch {
    // keep raw pathPart
  }
  if (rootPath) {
    const normRoot = rootPath.replace(/\/+$/, '');
    if (pathPart.startsWith(normRoot + '/')) {
      pathPart = pathPart.slice(normRoot.length + 1);
    }
  }
  if (!pathPart) return null;
  return { filePath: pathPart, line };
}

export function extractFileAnchorsFromMd(
  md: string,
  rootPath?: string,
  extraAnchors: SymbolAnchor[] = []
): SymbolAnchor[] {
  const anchors: SymbolAnchor[] = [];
  const seen = new Set<string>();
  const add = (a: SymbolAnchor) => {
    if (!a.filePath) return;
    if (seen.has(a.filePath)) return;
    seen.add(a.filePath);
    anchors.push(a);
  };

  const re = /\]\((file:\/\/[^)\s]+)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) !== null) {
    const parsed = parseFileUrl(m[1], rootPath);
    if (parsed) add(parsed);
  }
  for (const ea of extraAnchors) add(ea);
  return anchors;
}

export function isClickableSymbol(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 3 || trimmed.length > 160) return false;
  if (SKIP_SYMBOLS.has(trimmed)) return false;
  if (!SYMBOL_EXPR_RE.test(trimmed)) return false;
  // Skip bare ALL_CAPS enum/mode names like NONE, FULL, PIECEWISE
  if (/^[A-Z][A-Z0-9_]*$/.test(trimmed)) return false;
  // Accept dotted expressions (self.engine_core.add_request_async()), function calls (foo()), CamelCase classes, or snake_case names >= 5 chars
  if (trimmed.includes('.') || trimmed.endsWith(')')) return true;
  if (/^[A-Z][a-zA-Z0-9]*[a-z][a-zA-Z0-9]*$/.test(trimmed)) return true;
  if (/^[a-z_][a-z0-9_]{4,}$/.test(trimmed) && trimmed.includes('_')) return true;
  return false;
}

function InlineMarkdownLink({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
}) {
  const { tx } = useI18n();
  const { qaId, rootPath, onJumpFile } = useContext(MarkdownJumpContext);
  const parsed = href ? parseFileUrl(href, rootPath) : null;
  if (parsed) {
    return (
      <InsideLinkContext.Provider value={true}>
        <button
          type="button"
          className="md-file-link"
          title={tx(
            `跳转到 ${parsed.filePath}${parsed.line ? `:${parsed.line}` : ''}`,
            `Jump to ${parsed.filePath}${parsed.line ? `:${parsed.line}` : ''}`
          )}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onJumpFile(parsed.filePath, parsed.line, qaId);
          }}
        >
          {children}
        </button>
      </InsideLinkContext.Provider>
    );
  }
  if (!href) {
    return <span onClick={(e) => e.preventDefault()}>{children}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function InlineMarkdownCode({
  className,
  children,
  node,
  ...props
}: {
  className?: string;
  children?: ReactNode;
  node?: { position?: { start?: { line?: number }; end?: { line?: number } } };
}) {
  const { tx } = useI18n();
  const { qaId, anchors, onJumpFile, onJumpSymbol } = useContext(MarkdownJumpContext);
  const insideLink = useContext(InsideLinkContext);
  const rawText = String(children ?? '');
  const isBlock = isMarkdownBlockCode(className, rawText, node);

  if (!isBlock && !insideLink) {
    const text = rawText.replace(/\n$/, '');
    const fileRef = parseFileRef(text);
    if (fileRef) {
      return (
        <button
          type="button"
          className="md-file-link"
          title={tx(
            `跳转到 ${fileRef.filePath}${fileRef.line ? `:${fileRef.line}` : ''}`,
            `Jump to ${fileRef.filePath}${fileRef.line ? `:${fileRef.line}` : ''}`
          )}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onJumpFile(fileRef.filePath, fileRef.line, qaId)}
        >
          {text}
        </button>
      );
    }
    if (onJumpSymbol && isClickableSymbol(text)) {
      return (
        <button
          type="button"
          className="md-symbol-link"
          title={tx(`点击查找 ${text} 定义`, `Find definition for ${text}`)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onJumpSymbol(text, anchors ?? [], qaId);
          }}
        >
          {text}
        </button>
      );
    }
  }

  return (
    <code className={className} {...props}>
      {children}
    </code>
  );
}

export const STABLE_MD_COMPONENTS = {
  code: InlineMarkdownCode,
  a: InlineMarkdownLink,
};
