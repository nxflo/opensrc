import { useState } from 'react'
import { Box, Text, useInput } from 'ink'

interface Props {
  disabled?: boolean
  history?: string[]
  onSubmit: (value: string) => void
}

export function InputBar({ disabled = false, history = [], onSubmit }: Props) {
  const [value, setValue] = useState('')
  const [historyIndex, setHistoryIndex] = useState(-1)

  useInput((input, key) => {
    if (disabled) return

    if (key.upArrow && history.length > 0) {
      const nextIdx = Math.min(historyIndex + 1, history.length - 1)
      setHistoryIndex(nextIdx)
      setValue(history[history.length - 1 - nextIdx] ?? '')
      return
    }

    if (key.downArrow) {
      if (historyIndex <= 0) {
        setHistoryIndex(-1)
        setValue('')
      } else {
        const nextIdx = historyIndex - 1
        setHistoryIndex(nextIdx)
        setValue(history[history.length - 1 - nextIdx] ?? '')
      }
      return
    }

    if (key.return) {
      const trimmed = value.trim()
      if (trimmed) {
        setValue('')
        setHistoryIndex(-1)
        onSubmit(trimmed)
      }
      return
    }

    if (key.backspace || key.delete) {
      setValue(v => v.slice(0, -1))
      return
    }

    if (key.ctrl || key.meta) return

    setValue(v => v + input)
  })

  return (
    <Box borderStyle="single" borderColor={disabled ? 'gray' : 'cyan'} paddingX={1}>
      <Text color={disabled ? 'gray' : 'green'}>you: </Text>
      <Text>{value}</Text>
      {!disabled && <Text color="cyan">█</Text>}
    </Box>
  )
}
