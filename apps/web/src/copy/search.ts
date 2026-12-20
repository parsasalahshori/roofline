/** The search button and its dialog. */
export const search = {
  /** The top-bar button's name. */
  open: 'Search',
  dialogTitle: 'Search',
  inputLabel: 'Search customers, jobs and addresses',
  placeholder: 'Search customers, jobs and addresses',
  hint: 'Type at least 2 characters to search.',
  searching: 'Searching…',
  customers: 'Customers',
  jobs: 'Jobs',
  addresses: 'Addresses',
  suggestions: 'Suggested addresses',
  measureSuggestionHint: 'Measure roof',
  actions: 'Actions',
  recent: 'Recent',
  /** Each action: its label and the words a query is matched against (lower case). */
  actionItems: {
    newJob: { label: 'New job', words: ['new', 'job', 'add', 'create'] },
    newCustomer: { label: 'New customer', words: ['new', 'customer', 'add', 'create'] },
    bookInspection: { label: 'Book an inspection', words: ['book', 'inspection', 'schedule', 'appointment', 'new'] },
    openCalendar: { label: 'Open calendar', words: ['open', 'calendar', 'schedule'] },
    downloadCustomers: { label: 'Download customers', words: ['download', 'customers', 'export', 'csv'] },
  },
  /** The action offered when the search looks like a street address. */
  measureRoof: (address: string) => `Measure roof at ${address}`,
  measureRoofHint: 'Locate home & measure roof from aerial/3D data',
  measureWindows: (address: string) => `Measure windows at ${address}`,
  measureWindowsHint: 'Count the windows and price their replacement',
  addressLocateBadge: 'Address lookup',
  addressLocateReady: 'Press Enter or pick an option above to locate and measure this address.',
  clear: 'Clear search',
  retry: 'Try again',
  searchFailed: 'Could not search right now.',
  noMatchesHint: 'Try a customer name, job number, or a street address like 123 Main St.',
  navArrowsKey: '↑↓',
  navArrowsLabel: 'Navigate',
  navEnterKey: 'Enter',
  navEnterLabel: 'Open',
  navEscKey: 'Esc',
  navEscLabel: 'Close',
  navHintsLabel: 'Keyboard shortcuts',
  listLabel: 'Search results',
  noMatches: (query: string) => `No matches for “${query}”`,
  /** Joins the pieces of a result's second line: stage, address, phone. Pieces that are missing are left out. */
  join: (parts: ReadonlyArray<string | null | undefined>) =>
    parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' · '),
} as const;
