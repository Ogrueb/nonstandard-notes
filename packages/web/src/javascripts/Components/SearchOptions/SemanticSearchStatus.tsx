import { SemanticSearchController } from '@/SemanticSearch/SemanticSearchController'
import { observer } from 'mobx-react-lite'

type Props = {
  semanticSearch: SemanticSearchController
}

/** Nonstandard Notes: one line about the semantic index, shown while it is being built or if it failed */
const SemanticSearchStatus = ({ semanticSearch }: Props) => {
  const { available, enabled, phase, notes, embedded, error } = semanticSearch

  if (!available || !enabled) {
    return null
  }

  let text: string | undefined
  if (phase === 'starting') {
    text = 'Semantic search: opening the index...'
  } else if (phase === 'indexing' || phase === 'paused') {
    const percent = notes > 0 ? Math.floor((embedded / notes) * 100) : 0
    text = `Semantic search: indexing, ${embedded.toLocaleString()} of ${notes.toLocaleString()} notes (${percent}%). Results improve as it goes.`
    if (phase === 'paused') {
      text += ' Paused while the app is in the background.'
    }
  } else if (phase === 'error') {
    text = `Semantic search is unavailable: ${
      error || 'unknown error'
    }. Plain search is used. Turn Semantic off and on to retry.`
  }

  if (!text) {
    return null
  }

  return (
    <div className="w-full text-xs text-passive-0" role="status">
      {text}
    </div>
  )
}

export default observer(SemanticSearchStatus)
