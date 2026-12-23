import { type ReactNode } from 'react'

/**
 * 轻量 Markdown 渲染器（无第三方依赖）。
 * 支持：标题、表格、代码块(```)、行内代码(`code`)、加粗(**)、斜体（星号或下划线）、
 * 链接([text](url))、有序/无序列表。其余按段落处理（保留换行）。
 *
 * 之所以自己实现而不引 react-markdown，是为了不增加 npm 依赖、不需要 npm install，
 * 直接随现有构建打包即可。模型返回的本就是标准 Markdown 文本，这里只负责把它解释出来。
 */

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line)

const isSeparatorRow = (line: string) => {
  const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c))
}

const parseCells = (line: string) =>
  line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())

// 行内语法：行内代码 / 加粗 / 斜体 / 链接
const INLINE_PATTERN =
  /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))/g

const renderInline = (text: string, keyPrefix: string): ReactNode[] => {
  const nodes: ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let idx = 0
  INLINE_PATTERN.lastIndex = 0

  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    const key = `${keyPrefix}-i-${idx++}`

    if (token.startsWith('`')) {
      nodes.push(
        <code
          key={key}
          style={{
            background: 'var(--accent-soft)',
            color: 'var(--text)',
            padding: '1px 6px',
            borderRadius: '5px',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: '0.92em',
          }}
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('**') || token.startsWith('__')) {
      nodes.push(
        <strong key={key} style={{ fontWeight: 700, color: 'var(--text-strong)' }}>
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)
      if (linkMatch && /^https?:\/\//i.test(linkMatch[2])) {
        nodes.push(
          <a
            key={key}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--accent-hover)', textDecoration: 'underline' }}
          >
            {linkMatch[1]}
          </a>,
        )
      } else {
        nodes.push(token)
      }
    } else {
      // *italic* or _italic_
      nodes.push(
        <em key={key} style={{ fontStyle: 'italic' }}>
          {token.slice(1, -1)}
        </em>,
      )
    }
    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

const isUnorderedItem = (line: string) => /^\s*[-*•]\s+/.test(line)
const isOrderedItem = (line: string) => /^\s*\d+[.)]\s+/.test(line)

export const renderMarkdown = (text: string, keyPrefix: string): ReactNode[] => {
  const lines = text.split('\n')
  const nodes: ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    // 代码块 ```lang ... ```
    if (/^```/.test(trimmed)) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i += 1
      }
      i += 1 // 跳过结尾 ```
      nodes.push(
        <pre
          key={`${keyPrefix}-pre-${i}`}
          style={{
            margin: '10px 0',
            padding: '12px 14px',
            background: 'var(--chat-question-bg)',
            border: '1px solid var(--chat-question-border)',
            borderRadius: '10px',
            overflowX: 'auto',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: '13px',
            lineHeight: 1.6,
            color: 'var(--text)',
            whiteSpace: 'pre',
          }}
        >
          {codeLines.join('\n')}
        </pre>,
      )
      continue
    }

    // 表格
    if (isTableRow(line) && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
      const headerCells = parseCells(line)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && isTableRow(lines[i])) {
        bodyRows.push(parseCells(lines[i]))
        i += 1
      }
      nodes.push(
        <div key={`${keyPrefix}-table-${i}`} style={{ overflowX: 'auto', margin: '10px 0' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '420px' }}>
            <thead>
              <tr>
                {headerCells.map((cell, idx) => (
                  <th
                    key={`${keyPrefix}-th-${idx}`}
                    style={{
                      border: '1px solid var(--border-strong)',
                      padding: '6px 8px',
                      textAlign: 'left',
                      background: 'var(--surface-elevated)',
                    }}
                  >
                    {renderInline(cell, `${keyPrefix}-th-${idx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rowIdx) => (
                <tr key={`${keyPrefix}-row-${rowIdx}`}>
                  {row.map((cell, colIdx) => (
                    <td
                      key={`${keyPrefix}-td-${rowIdx}-${colIdx}`}
                      style={{
                        border: '1px solid var(--border-line)',
                        padding: '6px 8px',
                        verticalAlign: 'top',
                      }}
                    >
                      {renderInline(cell, `${keyPrefix}-td-${rowIdx}-${colIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    // 标题
    if (trimmed.startsWith('### ')) {
      nodes.push(
        <h4 key={`${keyPrefix}-h3-${i}`} style={{ margin: '12px 0 6px', fontSize: '15px' }}>
          {renderInline(trimmed.slice(4), `${keyPrefix}-h3-${i}`)}
        </h4>,
      )
      i += 1
      continue
    }
    if (trimmed.startsWith('## ')) {
      nodes.push(
        <h3 key={`${keyPrefix}-h2-${i}`} style={{ margin: '14px 0 8px', fontSize: '17px' }}>
          {renderInline(trimmed.slice(3), `${keyPrefix}-h2-${i}`)}
        </h3>,
      )
      i += 1
      continue
    }
    if (trimmed.startsWith('# ')) {
      nodes.push(
        <h2 key={`${keyPrefix}-h1-${i}`} style={{ margin: '16px 0 10px', fontSize: '19px' }}>
          {renderInline(trimmed.slice(2), `${keyPrefix}-h1-${i}`)}
        </h2>,
      )
      i += 1
      continue
    }

    // 列表（连续的有序/无序项归为一组）
    if (isUnorderedItem(line) || isOrderedItem(line)) {
      const ordered = isOrderedItem(line)
      const items: ReactNode[] = []
      const startIndex = i
      while (i < lines.length && (isUnorderedItem(lines[i]) || isOrderedItem(lines[i]))) {
        const itemText = lines[i].replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
        items.push(
          <li key={`${keyPrefix}-li-${i}`} style={{ margin: '3px 0' }}>
            {renderInline(itemText, `${keyPrefix}-li-${i}`)}
          </li>,
        )
        i += 1
      }
      const listStyle = {
        margin: '6px 0',
        paddingLeft: '22px',
        lineHeight: 1.7,
      } as const
      nodes.push(
        ordered ? (
          <ol key={`${keyPrefix}-ol-${startIndex}`} style={listStyle}>
            {items}
          </ol>
        ) : (
          <ul key={`${keyPrefix}-ul-${startIndex}`} style={listStyle}>
            {items}
          </ul>
        ),
      )
      continue
    }

    // 段落（聚合到下一个块级元素之前）
    const paragraphLines: string[] = [line]
    i += 1
    while (i < lines.length) {
      const next = lines[i]
      const nextTrimmed = next.trim()
      const nextIsBlock =
        /^```/.test(nextTrimmed) ||
        (isTableRow(next) && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) ||
        nextTrimmed.startsWith('# ') ||
        nextTrimmed.startsWith('## ') ||
        nextTrimmed.startsWith('### ') ||
        isUnorderedItem(next) ||
        isOrderedItem(next)
      if (nextIsBlock) break
      paragraphLines.push(next)
      i += 1
    }

    const paragraph = paragraphLines.join('\n')
    if (paragraph.trim()) {
      nodes.push(
        <p key={`${keyPrefix}-p-${i}`} style={{ whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>
          {renderInline(paragraph, `${keyPrefix}-p-${i}`)}
        </p>,
      )
    } else {
      nodes.push(<div key={`${keyPrefix}-sp-${i}`} style={{ height: '8px' }} />)
    }
  }

  return nodes
}
