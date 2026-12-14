/**
 * Derives the workspace browser tree from caller-projected Workspace and
 * Session order. Unassigned Sessions trail under Ungrouped; only the selected
 * blank Session remains visible.
 */
import {
  type SessionListState, type SessionSearchResultItem, type SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import { selectSessionDirectory } from '@deepseek-ai/dsh-api-session-controller/client/directories'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  SessionStatusSnapshot,
} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TextSearchIndex, type SearchKeys } from '@deepseek-ai/dsh-util-text-search'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { workspaceTitleOf } from '@deepseek-ai/dsh-util-workspace-path'
import {
  type AnnotationFilter, DEFAULT_PRIORITY, NO_ANNOTATIONS, type SessionAnnotation,
} from './annotations.ts'

/** Group key for Sessions outside every Workspace. */
export const UNGROUPED_KEY = ''

/**
 * Resolve the Workspace browser group that owns one Session.
 * @param workspaces - authoritative Workspace membership.
 * @param sessionId - Session whose browser group is required.
 * @returns owning Workspace id, or {@link UNGROUPED_KEY} when no Workspace accounts for it.
 */
export function owningGroupKey(
  workspaces: readonly WorkspaceView[],
  sessionId: SessionId,
): string {
  return (workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
    ?.workspaceId as string | undefined) ?? UNGROUPED_KEY
}

/** Pending interaction kinds with dedicated Workspace-row presentation. */
export type SessionPendingInteractionStatus = 'approval' | 'plan-review' | 'question'
type SessionStatuses = SessionStatusSnapshot

/**
 * Resolve the browser row that represents the main view's Session.
 * @param list - sessions list snapshot; `mainView` retention marks the viewed Session.
 * @returns the viewed Session, or, for a subagent or side Session, the first ancestor of neither origin reached
 *   through `list`; a missing parent or a lineage cycle stops at the last such Session reached.
 */
export function currentRowSessionId(list: SessionListState): SessionId | undefined {
  let session = Object.values(list.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
  const seen = new Set<SessionId>()
  while ((session?.origin === 'subagent' || session?.origin === 'side') && session.parentId !== undefined && !seen.has(session.id)) {
    seen.add(session.id)
    const parent: SessionSummary | undefined = list.byId[session.parentId]
    if (parent === undefined) break
    session = parent
  }
  return session?.id
}

/** One top-level session row in a group or the flat list. */
export interface SessionNode {
  id: SessionId
  /** Stored title, or empty; the renderer localizes blank and unnamed row labels. */
  title: string
  /** The provisional blank session (renderer shows the localized New Session title). */
  blank: boolean
  /** A Session-scoped UI consumer is awaiting this user. */
  pendingInteraction?: SessionPendingInteractionStatus
  running: boolean
  /** Running direct children in the loaded subagent catalog. */
  runningSubagentCount: number
  /** Host-confirmed unread completion or explicit unread mark. */
  completed: boolean
  /** Latest unread completion ended with an execution error. */
  failed: boolean
  /** In the registry-global pin set: leads its section, reorderable only among pinned rows. */
  pinned: boolean
  /** In the registry-global archive set: shown grayed in place and not openable. */
  archived: boolean
  updatedAt: number
  /** The row's own user annotation; absent at every default. */
  annotation?: SessionAnnotation
  /** Workspace root the Session works in; absent when the Host reports none or an empty path. */
  cwd?: string
}

/** Session order selected by the Workspace browser. */
export type SessionOrderBy = 'manual' | 'updated' | 'priority'

/** One workspace group section: header row facts + visible top-level session rows. */
export interface GroupNode {
  /** Group key: the workspace id or {@link UNGROUPED_KEY}. */
  key: string
  /** Backing Workspace id; absent only for the ungrouped bucket. */
  workspaceId: WorkspaceId | undefined
  cwd: string | undefined
  /** Workspace creation time (epoch ms); absent only for the ungrouped bucket. */
  createdAt: number | undefined
  label: string
  /** Total visible sessions in the group. */
  sessionCount: number
  expanded: boolean
  /** The group contains the selected session (active folder tint; supplied here so the renderer never scans). */
  containsCurrent: boolean
  /** Visible session rows (empty while the group is folded). */
  sessions: readonly SessionNode[]
}

/** One flat search row combining list metadata with an optional content match. */
export interface SearchResultNode {
  id: SessionId
  title: string
  workspace: string
  /** A Session-scoped UI consumer is awaiting this user. */
  pendingInteraction?: SessionPendingInteractionStatus
  running: boolean
  /** Running direct children in the loaded subagent catalog. */
  runningSubagentCount: number
  /** Host-confirmed unread completion or explicit unread mark. */
  completed: boolean
  /** Latest unread completion ended with an execution error. */
  failed: boolean
  /** In the registry-global archive set: shown grayed and not openable. */
  archived: boolean
  snippet?: string
  /** The row's own user annotation; absent at every default. */
  annotation?: SessionAnnotation
}

/** Bounded merged search projection plus the refine-query hint bit. */
export interface SearchResultSet {
  items: readonly SearchResultNode[]
  hasMore: boolean
}

/** Viewing state consumed by the derivation. */
export interface TreeView {
  expandedGroups: readonly string[]
  /** Browser-local order for Sessions without a backing Workspace account. */
  ungroupedOrder?: readonly string[]
  /**
   * Project-section order matching the browser's selected Session order:
   * `activity` ranks sections by their newest visible Session, `registry`
   * (the default) keeps the Host's project order and manual drag positions.
   */
  groupOrder?: 'registry' | 'activity'
}

interface Group {
  key: string
  workspaceId: WorkspaceId | undefined
  cwd: string | undefined
  createdAt: number | undefined
  label: string
  sessions: SessionSummary[]
}

/**
 * Directory display label: basename of the path (both separators accepted).
 * Ungrouped-bucket fallback for surfaces without a workspace title.
 * @param cwd - directory path, or undefined for the ungrouped bucket.
 * @returns basename, the raw cwd when it has no basename, or an empty ungrouped marker.
 */
export function workspaceLabel(cwd: string | undefined): string {
  if (cwd === undefined || cwd === '') return ''
  const base = workspaceTitleOf(cwd)
  return base !== '' ? base : cwd
}

/**
 * Project known account members by current Session recency.
 * @param sessionIds - authoritative account membership.
 * @param summaries - current Session summaries; members without a summary are omitted until it arrives.
 * @returns known members newest first, with Session identity as the deterministic tie-break.
 */
export function orderByRecency(
  sessionIds: readonly SessionId[],
  summaries: SessionListState['byId'],
): SessionId[] {
  return sessionIds.flatMap((id) => {
    const summary = summaries[id]
    if (summary === undefined) return []
    return [{ id, rank: summary.updatedAt }]
  })
    .sort((a, b) => {
      if (a.rank !== b.rank) return b.rank - a.rank
      return a.id < b.id ? -1 : 1
    })
    .map(member => member.id)
}

/**
 * Reconcile a browser-local manual order with current account membership.
 * Saved entries retain their relative order; new ordinary members follow them by recency.
 * @param memberIds - authoritative account membership.
 * @param savedOrder - previously saved browser-local order.
 * @param summaries - current Session metadata; unknown new members wait for their summaries.
 * @param rowState - global pin and archive membership; only account members can supplement the order.
 * @returns saved relative positions plus missing members ordered by pin, recency, and archive status.
 */
export function reconcileManualOrder(
  memberIds: readonly SessionId[],
  savedOrder: readonly string[] | undefined,
  summaries: SessionListState['byId'],
  rowState?: Pick<SessionRowState, 'pinnedSessionIds' | 'archivedSessionIds'>,
): SessionId[] {
  const members = new Map(memberIds.map(id => [id as string, id]))
  const included = new Set<string>()
  const ordered: SessionId[] = []
  for (const key of savedOrder ?? []) {
    const id = members.get(key)
    if (id === undefined || included.has(key)) continue
    ordered.push(id)
    included.add(key)
  }
  const archived = new Set(rowState?.archivedSessionIds)
  const pins: SessionId[] = []
  for (const sessionId of rowState?.pinnedSessionIds ?? []) {
    const id = members.get(sessionId)
    if (id === undefined || included.has(id) || archived.has(id) || summaries[id] === undefined) continue
    pins.push(id)
    included.add(id)
  }
  const ordinary: SessionId[] = []
  const archives: SessionId[] = []
  for (const id of orderByRecency([...members.values()].filter(id => !included.has(id)), summaries)) {
    if (archived.has(id)) archives.push(id)
    else ordinary.push(id)
  }
  return [...pins, ...ordered, ...ordinary, ...archives]
}

/**
 * Keep the selected provisional New Session ahead of either base order.
 * @param order - recency or reconciled manual order.
 * @param currentBlank - selected blank Session in this account, when present.
 * @returns a copy with the selected blank first and no duplicate slot.
 */
export function pinCurrentBlank(
  order: readonly SessionId[],
  currentBlank: SessionId | undefined,
): SessionId[] {
  if (currentBlank === undefined) return [...order]
  return [currentBlank, ...order.filter(id => id !== currentBlank)]
}

/**
 * Archived-row visibility choice: the default hides archived rows, `show`
 * mixes them into their kept slots, and `only` restricts the view (and
 * search) to archived rows.
 */
export type ArchivedFilter = 'default' | 'show' | 'only'

/**
 * Membership facts every derivation shares for one render: the selected
 * Session, the archive set, and the two filters the browser applies together.
 */
interface Visibility {
  current: SessionId | undefined
  archived: ReadonlySet<SessionId>
  archivedFilter: ArchivedFilter
  annotations: Readonly<Record<SessionId, SessionAnnotation>>
  annotationFilter: AnnotationFilter
}

/** Whether one annotation passes the annotation filter. */
function annotationVisible(session: SessionSummary, visibility: Visibility): boolean {
  switch (visibility.annotationFilter) {
    case 'all':
      return true
    case 'favorite':
      return visibility.annotations[session.id]?.favorite === true
    case 'reviewLater':
      return visibility.annotations[session.id]?.reviewLater === true
    /* v8 ignore next 2 -- closed-union backstop; only reached if the filter is forged */
    default:
      return assertNever(visibility.annotationFilter)
  }
}

/**
 * Ordinary sessions are visible; among blank sessions, only the current one
 * is visible. Subagent children use their parent header catalog, and side
 * conversations open from their source Session's right Sidebar; archived
 * sessions follow the archived filter while their accounting slots remain
 * either way so unarchiving restores position. The annotation filter applies
 * to every remaining row.
 */
function sessionVisible(session: SessionSummary, visibility: Visibility): boolean {
  if (session.origin === 'subagent' || session.origin === 'side') return false
  if (session.blank && session.id !== visibility.current) return false
  if (!annotationVisible(session, visibility)) return false
  switch (visibility.archivedFilter) {
    case 'default':
      return !visibility.archived.has(session.id)
    case 'show':
      return true
    case 'only':
      return visibility.archived.has(session.id)
    /* v8 ignore next 2 -- closed-union backstop; only reached if the filter is forged */
    default:
      return assertNever(visibility.archivedFilter)
  }
}

/** Registry-global row state consumed by every tree derivation. */
export interface SessionRowState {
  /** Registry-global pin ids; pinned rows lead their section in the local order. */
  pinnedSessionIds: readonly SessionId[]
  /** Archive set; members keep their slots and show grayed while visible. */
  archivedSessionIds: readonly SessionId[]
  /** Archived-row visibility choice applied to lists and search alike. */
  archivedFilter: ArchivedFilter
  /** Per-Session annotations; absent before the browser stored any. */
  annotations?: Readonly<Record<SessionId, SessionAnnotation>>
  /** Annotation filter applied to list rows; absent reads as no filter. */
  annotationFilter?: AnnotationFilter
}

/**
 * Build the shared membership context for one derivation pass.
 * @param list - sessions list snapshot (the retained main-view Session is current).
 * @param rowState - registry-global pin and archive sets, annotations, and both filters.
 * @returns the context `sessionVisible` and `sessionNode` consume.
 */
function visibilityOf(list: SessionListState, rowState: SessionRowState): Visibility {
  return {
    current: currentRowSessionId(list),
    archived: new Set(rowState.archivedSessionIds),
    archivedFilter: rowState.archivedFilter,
    annotations: rowState.annotations ?? NO_ANNOTATIONS,
    annotationFilter: rowState.annotationFilter ?? 'all',
  }
}

/**
 * Keep the visible New Session placeholder first, then partition pinned and
 * ordinary rows without changing either partition's caller order.
 */
function sectionMembers(
  members: readonly SessionSummary[],
  pinned: ReadonlySet<SessionId>,
  archived: ReadonlySet<SessionId>,
): SessionSummary[] {
  const placeholders: SessionSummary[] = []
  const leading: SessionSummary[] = []
  const rest: SessionSummary[] = []
  for (const member of members) {
    if (member.blank) placeholders.push(member)
    else if (!archived.has(member.id) && pinned.has(member.id)) leading.push(member)
    else rest.push(member)
  }
  return [...placeholders, ...leading, ...rest]
}

/**
 * A blank session is the selected Workspace's provisional New Session row;
 * its canonical title never enters search (blank rows are query-excluded)
 * and the renderer localizes its display label. Unnamed history also yields an
 * empty title for localization and does not match a directory-name title search.
 */
function sessionTitle(session: SessionSummary): string {
  return session.blank ? '' : (session.title?.trim() ?? '')
}

/** Build one group without projecting session lineage into presentation. */
function buildGroup(
  key: string,
  workspaceId: WorkspaceId | undefined,
  cwd: string | undefined,
  createdAt: number | undefined,
  label: string,
  members: readonly SessionSummary[],
): Group {
  return { key, workspaceId, cwd, createdAt, label, sessions: [...members] }
}

/** Apply a stored Ungrouped order and append newly loose Sessions by recency. */
function orderedUngrouped(
  members: readonly SessionSummary[],
  stored: readonly string[] | undefined,
  summaries: SessionListState['byId'],
): SessionSummary[] {
  const byId = new Map(members.map(session => [session.id as string, session]))
  const ids = stored === undefined
    ? orderByRecency(members.map(session => session.id), summaries)
    : reconcileManualOrder(members.map(session => session.id), stored, summaries)
  return ids.flatMap((id) => {
    const session = byId.get(id)
    /* v8 ignore next -- ids are projected exclusively from the members used to build byId. */
    return session === undefined ? [] : [session]
  })
}

/**
 * Group Sessions by Workspace: one group per caller-ordered entity, with
 * members resolved from caller-ordered sessionIds. Sessions outside every
 * Workspace trail in the browser-local Ungrouped order, which falls back to
 * recency before that order is initialized.
 * @param list - sessions list snapshot.
 * @param workspaces - real Workspaces in Host group order with caller-projected Session order.
 * @param archived - archived Session ids.
 * @param archivedFilter - archived-row visibility.
 * @param ungroupedOrder - browser-local Ungrouped Session order.
 * @param groupOrder - project-section order selected by the browser.
 * @returns group sections in render order.
 */
function groupByWorkspace(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  visibility: Visibility,
  ungroupedOrder: readonly string[] | undefined,
  groupOrder: 'registry' | 'activity',
): Group[] {
  const groups: Group[] = []
  const accounted = new Set<SessionId>()
  for (const workspace of workspaces) {
    const members: SessionSummary[] = []
    for (const id of workspace.sessionIds) {
      const summary = list.byId[id]
      if (summary === undefined) continue // account may lead the list pull; the row appears when the summary lands
      accounted.add(id)
      if (!sessionVisible(summary, visibility)) continue
      members.push(summary)
    }
    // A view that restricts rows to a marked subset lists those rows, not the
    // Workspace inventory, so a Workspace left with no visible Session
    // contributes no group.
    if (members.length === 0
      && (visibility.archivedFilter === 'only' || visibility.annotationFilter !== 'all')) continue
    groups.push(buildGroup(
      workspace.workspaceId, workspace.workspaceId, workspace.path,
      Date.parse(workspace.createdAt), workspace.title, members,
    ))
  }
  const stray = list.ids
    .map(id => list.byId[id])
    .filter((s): s is SessionSummary =>
      s !== undefined && !accounted.has(s.id) && sessionVisible(s, visibility))
  if (stray.length > 0) {
    groups.push(buildGroup(
      UNGROUPED_KEY,
      undefined,
      undefined,
      undefined,
      '',
      orderedUngrouped(stray, ungroupedOrder, list.byId),
    ))
  }
  return groupOrder === 'activity' ? orderGroupsByActivity(groups) : groups
}

/**
 * Order project groups by their most recent Session activity, newest first.
 * The registry order is manual (drag order); without it every import lands
 * wherever creation order put the project. Groups with no visible Session and
 * groups whose latest times tie keep caller order after the ranked ones, and
 * the Ungrouped bucket always trails.
 * @param groups - groups in caller order.
 * @returns workspace groups newest-activity first, Ungrouped last.
 */
function orderGroupsByActivity(groups: readonly Group[]): Group[] {
  const rank = (group: Group): number =>
    group.sessions.reduce((latest, session) => Math.max(latest, session.updatedAt), 0)
  const ungrouped = groups.filter(group => group.key === UNGROUPED_KEY)
  const known = groups.filter(group => group.key !== UNGROUPED_KEY)
  const ranked = known.map((group, index) => ({ group, index, rank: rank(group) }))
    .sort((a, b) => {
      if (a.rank !== b.rank) return b.rank - a.rank
      return a.index - b.index
    })
    .map(entry => entry.group)
  return [...ranked, ...ungrouped]
}

/** Keep navigation presentation independent from domain-owned interaction objects. */
function visiblePendingKind(kind: string | undefined): SessionPendingInteractionStatus | undefined {
  switch (kind) {
    case 'approval':
    case 'plan-review':
    case 'question':
      return kind
    default:
      return undefined
  }
}

function runningChildCount(list: SessionListState, parentId: SessionId, statuses: SessionStatuses): number {
  return list.projectionsBySession[parentId]?.values.subagentCatalog?.reduce(
    (count, child) => count + ((statuses.get(child.id)?.running ?? list.byId[child.id]?.running) === true ? 1 : 0),
    0,
  ) ?? 0
}

function sessionNode(
  s: SessionSummary,
  list: SessionListState,
  statuses: SessionStatuses,
  pinned: ReadonlySet<SessionId>,
  visibility: Visibility,
): SessionNode {
  const status = statuses.get(s.id)
  const pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind)
  const annotation = visibility.annotations[s.id]
  // Rows show the checkout the Session works in; grouping stays with the header's original project.
  const root = selectSessionDirectory(list, s.id)
  return {
    id: s.id,
    title: sessionTitle(s),
    blank: s.blank,
    running: status?.running ?? s.running,
    runningSubagentCount: runningChildCount(list, s.id, statuses),
    completed: status?.completionUnread === true,
    failed: status?.completionFailed === true,
    pinned: !visibility.archived.has(s.id) && pinned.has(s.id),
    archived: visibility.archived.has(s.id),
    updatedAt: s.updatedAt,
    ...(annotation === undefined ? {} : { annotation }),
    ...(root === undefined || root === '' ? {} : { cwd: root }),
    ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
  }
}

/**
 * Derive the workspace browser groups with every session as a top-level row.
 *
 * Every group shows, except that the archived-only filter drops groups
 * without visible members; sessions populate under expanded groups with
 * pinned rows leading in the selected local order. Blank sessions are
 * excluded except for the selected provisional New Session row; archived
 * sessions keep their slots and appear per the archived filter. Content
 * search lives outside this derivation (see {@link deriveSearchResults}).
 * @param list - sessions list snapshot (`mainView` retention feeds containsCurrent).
 * @param workspaces - real Workspaces in Host group order with caller-projected Session order.
 * @param rowState - registry-global pin and archive sets plus the archived filter.
 * @param statuses - unified UI status by Session.
 * @param view - local expansion arrays.
 * @returns group sections in render order.
 */
export function deriveGroups(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  rowState: SessionRowState,
  statuses: SessionStatuses,
  view: TreeView,
): GroupNode[] {
  const visibility = visibilityOf(list, rowState)
  const pinned = new Set(rowState.pinnedSessionIds)
  const expandedGroups = new Set(view.expandedGroups)
  const current = visibility.current
  const currentGroup = current === undefined
    ? undefined
    : owningGroupKey(workspaces, current)
  const groups: GroupNode[] = []
  for (const g of groupByWorkspace(
    list,
    workspaces,
    visibility,
    view.ungroupedOrder,
    view.groupOrder ?? 'registry',
  )) {
    const expanded = expandedGroups.has(g.key)
    groups.push({
      key: g.key,
      workspaceId: g.workspaceId,
      cwd: g.cwd,
      createdAt: g.createdAt,
      label: g.label,
      sessionCount: g.sessions.length,
      expanded,
      containsCurrent: g.key === currentGroup,
      sessions: expanded
        ? sectionMembers(g.sessions, pinned, visibility.archived)
          .map(session => sessionNode(session, list, statuses, pinned, visibility))
        : [],
    })
  }
  return groups
}

/**
 * Select complete flat-list membership, independently of archive visibility.
 * @param list - sessions list snapshot.
 * @returns known ordinary Session ids, including archives and only the current blank.
 */
export function sessionMemberIds(list: SessionListState): SessionId[] {
  return visibleSessionIds(list, [], 'show')
}

/**
 * Select every Session the current row state shows, across all Workspaces.
 * @param list - sessions list snapshot.
 * @param rowState - archive set, annotations, and both filters.
 * @returns visible Session ids in list order.
 */
export function filteredSessionIds(list: SessionListState, rowState: SessionRowState): SessionId[] {
  const visibility = visibilityOf(list, rowState)
  return list.ids.filter((id) => {
    const session = list.byId[id]
    return session !== undefined && sessionVisible(session, visibility)
  })
}

/**
 * Select visible flat-list members without deriving row presentation or ordering.
 * @param list - sessions list snapshot.
 * @param archivedSessionIds - registry-global archive set.
 * @param archivedFilter - archived-row visibility choice.
 * @returns known visible Session ids in list order, including ordinary forks and only the current blank.
 */
export function visibleSessionIds(
  list: SessionListState,
  archivedSessionIds: readonly SessionId[],
  archivedFilter: ArchivedFilter,
): SessionId[] {
  const visibility = visibilityOf(list, { pinnedSessionIds: [], archivedSessionIds, archivedFilter })
  return list.ids.filter((id) => {
    const s = list.byId[id]
    return s !== undefined && sessionVisible(s, visibility)
  })
}

/**
 * Rank Sessions by annotation priority (1 leads, an unset priority ranks with
 * 3), then by current recency, with Session identity as the deterministic tie-break.
 * @param sessionIds - account members to rank.
 * @param summaries - current Session summaries; members without one are omitted.
 * @param annotations - per-Session annotations holding the priorities.
 * @returns member ids in priority order.
 */
export function orderByPriority(
  sessionIds: readonly SessionId[],
  summaries: SessionListState['byId'],
  annotations: Readonly<Record<SessionId, SessionAnnotation>>,
): SessionId[] {
  return sessionIds.flatMap((id) => {
    const summary = summaries[id]
    if (summary === undefined) return []
    return [{ id, priority: annotations[id]?.priority ?? DEFAULT_PRIORITY, updatedAt: summary.updatedAt }]
  })
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority
      if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
      return a.id < b.id ? -1 : 1
    })
    .map(row => row.id)
}

/**
 * Derive flat rows from the browser's complete ordered Session ids, with
 * pinned rows fronted ahead of the supplied order.
 * @param list - sessions list snapshot used to select the ids.
 * @param sessionIds - complete account members in the selected order, including hidden archives.
 * @param rowState - registry-global pin and archive sets plus the archived filter.
 * @param statuses - unified UI status by Session.
 * @returns flat rows in sectioned order with current status indicators.
 */
export function deriveFlat(
  list: SessionListState,
  sessionIds: readonly SessionId[],
  rowState: SessionRowState,
  statuses: SessionStatuses,
): SessionNode[] {
  const visibility = visibilityOf(list, rowState)
  const pinned = new Set(rowState.pinnedSessionIds)
  const members = sessionIds.flatMap((id) => {
    const session = list.byId[id]
    return session !== undefined && sessionVisible(session, visibility) ? [session] : []
  })
  return sectionMembers(members, pinned, visibility.archived)
    .map(session => sessionNode(session, list, statuses, pinned, visibility))
}

/** Display label of each Session's Workspace: its first Workspace's title, else its cwd label. */
function workspaceLabels(workspaces: readonly WorkspaceView[]): (summary: SessionSummary) => string {
  const workspaceBySession = new Map<SessionId, string>()
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds) {
      if (!workspaceBySession.has(sessionId)) workspaceBySession.set(sessionId, workspace.title)
    }
  }
  return summary => workspaceBySession.get(summary.id) ?? workspaceLabel(summary.cwd)
}

/**
 * Search index over the Sessions sidebar search can show, newest first: title
 * and Workspace match fuzzily, the Session id as a substring. Blank placeholders
 * are left out because their canonical title displays localized.
 * @param list - session metadata authority.
 * @param workspaces - Workspace membership and display labels.
 * @param archivedSessionIds - registry-global archive set (members match per the archived filter).
 * @param archivedFilter - archived-row visibility choice; search follows it.
 * @param previous - the index of an earlier list; its prepared titles, labels, and ids are reused.
 * @returns the index {@link deriveSearchResults} searches.
 */
export function sessionSearchIndex(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  archivedSessionIds: readonly SessionId[],
  archivedFilter: ArchivedFilter,
  previous?: TextSearchIndex<SessionSummary>,
): TextSearchIndex<SessionSummary> {
  const visibility: Visibility = {
    current: currentRowSessionId(list),
    archived: new Set(archivedSessionIds),
    archivedFilter,
    annotations: NO_ANNOTATIONS,
    annotationFilter: 'all',
  }
  const labelOf = workspaceLabels(workspaces)
  const visible = list.ids.filter((id) => {
    const summary = list.byId[id]
    return summary !== undefined && !summary.blank && sessionVisible(summary, visibility)
  })
  const sessions = orderByRecency(visible, list.byId).map(id => list.byId[id] as SessionSummary)
  const keys = (summary: SessionSummary): SearchKeys => ({ fuzzy: [sessionTitle(summary), labelOf(summary)], substring: [summary.id] })
  return previous === undefined ? new TextSearchIndex(sessions, keys) : previous.update(sessions, keys)
}

/**
 * Merge immediate title/Workspace/Session id fuzzy matches, annotation tag and
 * note matches, and ranked Host content matches. Local rows lead best match
 * first, newest first among equal matches; content-only rows retain backend
 * order, and duplicate sessions receive the backend snippet in place.
 * @param list - session metadata authority.
 * @param workspaces - Workspace membership and display labels.
 * @param query - caller text; surrounding whitespace is ignored.
 * @param rowState - registry-global archive set, annotations, and both filters; search follows them.
 * @param statuses - unified UI status by Session.
 * @param content - ranked Host content-search page.
 * @param limit - protocol-owned maximum merged row count.
 * @param index - {@link sessionSearchIndex} of the same list, Workspaces, and archive choice.
 * @returns bounded deduplicated flat rows and a refine-query hint bit.
 */
export function deriveSearchResults(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  query: string,
  rowState: SessionRowState,
  statuses: SessionStatuses,
  content: { items: readonly SessionSearchResultItem[]; hasMore: boolean },
  limit: number,
  index: TextSearchIndex<SessionSummary>,
): SearchResultSet {
  const q = query.trim().toLowerCase()
  if (q === '') return { items: [], hasMore: false }
  const visibility = visibilityOf(list, rowState)
  const labelOf = workspaceLabels(workspaces)
  const contentBySession = new Map<SessionId, SessionSearchResultItem>()
  for (const item of content.items) {
    if (!contentBySession.has(item.sessionId)) contentBySession.set(item.sessionId, item)
  }
  // Tags and notes are user text, so they match like the title does; the chat
  // history itself stays out of the local pass.
  const annotationMatches = (id: SessionId): boolean => {
    const annotation = visibility.annotations[id]
    if (annotation === undefined) return false
    return (annotation.tags ?? []).some(tag => tag.toLowerCase().includes(q))
      || (annotation.note ?? '').toLowerCase().includes(q)
  }

  // The index is annotation-filter-agnostic, so its matches re-check the
  // caller's visibility here; annotation and content matches check below.
  const indexed = index.search(query).filter(summary => sessionVisible(summary, visibility))
  const seen = new Set(indexed.map(summary => summary.id))
  const annotated: SessionId[] = []
  for (const id of list.ids) {
    const summary = list.byId[id]
    // Blank placeholders never match a query (their canonical title displays
    // localized, so matching it would tie search to one language).
    if (summary === undefined || summary.blank || seen.has(id) || !sessionVisible(summary, visibility)) continue
    if (annotationMatches(id)) annotated.push(id)
  }
  const annotatedSummaries = orderByRecency(annotated, list.byId).map(id => list.byId[id] as SessionSummary)
  const orderedLocal: SessionSummary[] = [...indexed, ...annotatedSummaries]

  const ordered: SessionSummary[] = []
  const included = new Set<SessionId>()
  const include = (summary: SessionSummary): void => {
    if (included.has(summary.id)) return
    included.add(summary.id)
    ordered.push(summary)
  }
  for (const summary of orderedLocal) include(summary)
  for (const item of content.items) {
    const summary = list.byId[item.sessionId]
    if (summary !== undefined && !summary.blank && sessionVisible(summary, visibility)) include(summary)
  }

  return {
    items: ordered.slice(0, limit).map((summary) => {
      const match = contentBySession.get(summary.id)
      const status = statuses.get(summary.id)
      const pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind)
      const annotation = visibility.annotations[summary.id]
      return {
        id: summary.id,
        title: sessionTitle(summary),
        workspace: labelOf(summary),
        running: status?.running ?? summary.running,
        runningSubagentCount: runningChildCount(list, summary.id, statuses),
        ...(pendingInteraction === undefined
          ? {}
          : { pendingInteraction }),
        completed: status?.completionUnread === true,
        failed: status?.completionFailed === true,
        archived: visibility.archived.has(summary.id),
        ...(annotation === undefined ? {} : { annotation }),
        ...match === undefined ? {} : { snippet: match.snippet },
      }
    }),
    hasMore: content.hasMore || ordered.length > limit,
  }
}

/** Normalize separators for comparison without interpreting POSIX backslashes as separators. */
function folderPath(path: string): string {
  const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')
  return (windows ? path.replaceAll('\\', '/') : path).replace(/\/+$/, '')
}

/**
 * Find the nearest registered ancestor, excluding the Workspace directory itself.
 * Paths use Host spelling; matching is case-sensitive, like Workspace identity.
 * @param path - Workspace directory.
 * @param parents - registered Workspace directory paths.
 * @returns the owning parent path, or undefined when no parent contains the Workspace.
 */
export function owningParentFolder(path: string, parents: readonly string[]): string | undefined {
  const child = folderPath(path)
  let owner: string | undefined
  let length = -1
  for (const parent of parents) {
    const root = folderPath(parent)
    if (root.length > length && child !== root && child.startsWith(`${root}/`)) {
      owner = parent
      length = root.length
    }
  }
  return owner
}
