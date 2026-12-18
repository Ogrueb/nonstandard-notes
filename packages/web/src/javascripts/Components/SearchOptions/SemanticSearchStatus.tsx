import { SemanticSearchController } from '@/SemanticSearch/SemanticSearchController'
import { observer } from 'mobx-react-lite'

type Props = {
  semanticSearch: SemanticSearchController
}

/** Nonstandard Notes: one line about the semantic index, shown while it is being built or if it failed */
const SemanticSearchStatus = ({ semanticSearch }: Props) => {
  const { available, enabled, phase, notes, embedded, failed, error } = semanticSearch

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
  } else if (phase === 'ready' && failed > 0) {
    text = `Semantic search: ${failed.toLocaleString()} ${
      failed === 1 ? 'note' : 'notes'
    } could not be indexed by meaning and ${failed === 1 ? 'is' : 'are'} found by ${
      failed === 1 ? 'its' : 'their'
    } words only. ${failed === 1 ? 'It is' : 'They are'} tried again after an edit or a restart.`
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
