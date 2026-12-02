/** The top bar's search field. The text is owned by the Shell; Esc and × clear it. */
export function SearchBox({
  value,
  onChange,
  onFocus,
  onClear,
}: {
  value: string;
  onChange: (q: string) => void;
  onFocus: () => void;
  onClear: () => void;
}) {
  return (
    <div className="searchbox">
      <input
        type="search"
        className="searchbox-input"
        placeholder="搜索"
        aria-label="搜索"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            // Only the search: an editor hidden behind the panel listens for Escape on the document and would cancel.
            e.preventDefault();
            e.stopPropagation();
            onClear();
          }
        }}
      />
      {value !== '' && (
        <button type="button" className="searchbox-clear" aria-label="清空搜索" onClick={onClear}>
          ×
        </button>
      )}
    </div>
  );
}
