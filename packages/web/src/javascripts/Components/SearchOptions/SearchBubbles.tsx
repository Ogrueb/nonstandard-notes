import Bubble from '@/Components/Bubble/Bubble'
import { SearchOptionsController } from '@/Controllers/SearchOptionsController'
import { observer } from 'mobx-react-lite'
import { useCallback } from 'react'

type Props = {
  searchOptions: SearchOptionsController
  /** The enhanced options show semantic search as a checkbox instead */
  showSemantic?: boolean
}

const SearchBubbles = ({ searchOptions, showSemantic = true }: Props) => {
  const { includeProtectedContents, includeArchived, includeTrashed, semanticSearch } = searchOptions

  const toggleIncludeProtectedContents = useCallback(async () => {
    await searchOptions.toggleIncludeProtectedContents()
  }, [searchOptions])

  return (
    <>
      {showSemantic && semanticSearch?.available && (
        <Bubble label="Semantic" selected={semanticSearch.enabled} onSelect={semanticSearch.toggle} />
      )}
      <Bubble
        label="Protected Contents"
        selected={includeProtectedContents}
        onSelect={toggleIncludeProtectedContents}
      />
      <Bubble label="Archived" selected={includeArchived} onSelect={searchOptions.toggleIncludeArchived} />
      <Bubble label="Trashed" selected={includeTrashed} onSelect={searchOptions.toggleIncludeTrashed} />
    </>
  )
}

export default observer(SearchBubbles)
