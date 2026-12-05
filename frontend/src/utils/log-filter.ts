export const levelOptions = [
  { label: '全部', value: 'ALL' },
  { label: '信息', value: 'INFO' },
  { label: '警告', value: 'WARN' },
  { label: '错误', value: 'ERROR' },
  { label: '致命', value: 'FATAL' },
  { label: '无级别', value: 'None' }
]

export function filterLogs(text: string, level: string): string {
  if (level === 'ALL' || !levelOptions.some(option => option.value === level)) return text
  return text.split('\n').filter(line => {
    if (!line) return false
    const marker = /\[(INFO|WARN(?:ING)?|ERROR|FATAL)\]/i.exec(line)?.[1].toUpperCase()
    // Upstream stdout/stderr usually has no [None] tag. Do not discard it.
    if (level === 'None') return !marker
    return (marker === 'WARNING' ? 'WARN' : marker) === level
  }).join('\n')
}
