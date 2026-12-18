import Checkbox from '@/Components/Checkbox/Checkbox'
import { SearchOptionsController } from '@/Controllers/SearchOptionsController'
import { classNames } from '@standardnotes/snjs'
import { observer } from 'mobx-react-lite'
import SearchBubbles from './SearchBubbles'
import SearchOptionsSection, { ClearFilterButton } from './SearchOptionsSection'
import SearchTagFilters from './SearchTagFilters'
import SemanticSearchStatus from './SemanticSearchStatus'

type Props = {
  searchOptions: SearchOptionsController
  className?: string
}

const EnhancedSearchOptionsContent = ({ searchOptions, className }: Props) => {
  const { noteTitleOnly, tagFilterList, activeSearchFilterCount, semanticSearch } = searchOptions

  return (
    <div className={classNames('flex w-full flex-col gap-2', className)}>
      <div className="flex flex-col gap-2" onMouseDown={(event) => event.preventDefault()}>
        <div className="flex items-start justify-between gap-2">
          <Checkbox
            name="search-note-title-only"
            label="Search titles only"
            checked={noteTitleOnly}
            onChange={(event) => searchOptions.setNoteTitleOnly(event.target.checked)}
          />
          {activeSearchFilterCount > 0 && (
            <ClearFilterButton onClick={searchOptions.clearAllFilters}>Clear all filters</ClearFilterButton>
          )}
        </div>
        {semanticSearch?.available && (
          <Checkbox
            name="search-semantic"
            label="Semantic search (find notes by meaning, ranked)"
            checked={semanticSearch.enabled}
            onChange={(event) => semanticSearch.setEnabled(event.target.checked)}
          />
        )}
        {semanticSearch?.available && semanticSearch.enabled && (
          <Checkbox
            name="search-semantic-list-order"
            label="Show matches in list order (for example by date), not best first"
            checked={semanticSearch.keepListOrder}
            onChange={(event) => semanticSearch.setKeepListOrder(event.target.checked)}
          />
        )}
        {semanticSearch && <SemanticSearchStatus semanticSearch={semanticSearch} />}

        <SearchOptionsSection label="Include">
          <div className="flex flex-wrap gap-2">
            <SearchBubbles searchOptions={searchOptions} showSemantic={false} />
          </div>
        </SearchOptionsSection>
      </div>

      <SearchOptionsSection
        label="Filter by tag"
        action={
          tagFilterList.length > 0 ? (
            <ClearFilterButton onClick={searchOptions.clearTagFilters}>Clear tag filters</ClearFilterButton>
          ) : undefined
        }
      >
        <SearchTagFilters searchOptions={searchOptions} />
      </SearchOptionsSection>
    </div>
  )
}

export default observer(EnhancedSearchOptionsContent)
