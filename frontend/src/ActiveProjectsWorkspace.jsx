import {compareBlankJobNumbers,comparePendingProjects} from './projectDirectorySort.mjs';
import {readUnnumberedDirectory} from './unnumberedProjectDirectory.mjs';
import {teamBadgeTextColor} from './teamBadgeIdentity.js';
import {facetRows, projectDirectoryRows, projectDirectoryKey, isCompleted} from './viewFilters.js';
import useFacetSelectionCleanup from './useFacetSelectionCleanup.js';
import {contractorTokens, canonicalFilterKey, contractorFilterOptions, contractorFilterMatch} from './gcReference.js';
import useGcReference, { canReadGcReference } from './useGcReference.js';
import {shouldRevalidateOnReturn} from './pageReturnRefresh.js';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  GeneralContractorDisplay,
  generalContractorDisplayText,
} from './GeneralContractors.jsx';
import {
  MoneyValue,
  ProjectTeamBadges,
} from './BillingDisplay.jsx';
import ActiveProjectEditDrawer from './ActiveProjectEditDrawer.jsx';
import ProjectSetupAwaitingPanel from './ProjectSetupAwaitingPanel.jsx';
import ProjectSetupEditor from './ProjectSetupEditor.jsx';
import {mayAuthor,mayEditActiveProject} from './projectSetupAuthoring.mjs';
import ScheduleReviewFlag from './ScheduleReviewFlag.jsx';
import ForecastBalanceFlag from './ForecastBalanceFlag.jsx';
import {BalanceReviewAmount} from './BalanceReviewSummary.jsx';
import {downloadCsv} from './csvExport.js';
import {buildProjectDirectoryDataDump} from './dataDumpExports.js';


const ALL = '__ALL__';
const UNASSIGNED = '__UNASSIGNED__';
const DIRECTORY_CACHE_MAX_AGE_MS = 60_000;

let activeProjectsCache = {
  items: null,
  loadedAt: 0,
};

let completedProjectsCache = {
  items: null,
  loadedAt: 0,
};


function cacheIsFresh(cache) {
  return Array.isArray(cache?.items)
    && Date.now() - cache.loadedAt < DIRECTORY_CACHE_MAX_AGE_MS;
}


function writeDirectoryCache(cacheName, items) {
  const next = {
    items,
    loadedAt: Date.now(),
  };

  if (cacheName === 'completed') {
    completedProjectsCache = next;
  } else {
    activeProjectsCache = next;
  }
}


export function invalidateProjectsWorkspaceCache() {
  activeProjectsCache = {
    ...activeProjectsCache,
    loadedAt: 0,
  };

  completedProjectsCache = {
    ...completedProjectsCache,
    loadedAt: 0,
  };
}


function SummaryIcon({ name }) {
  const common = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  };

  if (name === 'pm') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle {...common} cx="9" cy="8" r="3" />
        <path {...common} d="M3.5 19c.7-3.2 2.5-5 5.5-5 1.6 0 2.9.5 3.9 1.4M17 14v6M14 17h6" />
      </svg>
    );
  }

  if (name === 'super') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path {...common} d="M4 20h16M6 20V9l6-5 6 5v11M9 20v-6h6v6" />
      </svg>
    );
  }

  if (name === 'duration') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle {...common} cx="12" cy="12" r="8" />
        <path {...common} d="M12 8v4l3 2M9 3h6" />
      </svg>
    );
  }

  if (name === 'start') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect {...common} x="4" y="5" width="16" height="15" rx="2" />
        <path {...common} d="M8 3v4M16 3v4M4 10h16M8 14h3M13 14h3M8 17h3" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect {...common} x="4" y="7" width="16" height="12" rx="2" />
      <path {...common} d="M9 7V5h6v2M4 12h16M10 12v2h4v-2" />
    </svg>
  );
}


function displayValue(value) {
  if (
    value === null
    || value === undefined
    || String(value).trim() === ''
  ) {
    return '—';
  }

  return String(value).trim();
}


function dateOnly(value) {
  if (!value) {
    return null;
  }

  const text = String(value).slice(0, 10);
  const date = new Date(`${text}T12:00:00`);

  return Number.isNaN(date.getTime())
    ? null
    : date;
}


function dateLabel(value) {
  const date = dateOnly(value);

  if (!date) {
    return '—';
  }

  return new Intl.DateTimeFormat(
    'en-US',
    {
      month: '2-digit',
      day: '2-digit',
      year: '2-digit',
    },
  ).format(date);
}


function quantityLabel(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '—';
  return Math.round(number).toLocaleString('en-US');
}


function sortedUnique(items, selector) {
  return [
    ...new Set(
      items
        .map(selector)
        .map(value => String(value || '').trim())
        .filter(Boolean),
    ),
  ].sort(
    (a, b) => a.localeCompare(
      b,
      undefined,
      {
        sensitivity: 'base',
        numeric: true,
      },
    ),
  );
}


function historicalLastOptions(
  options,
  historicalValues,
) {
  return [
    ...options.filter(
      value => !historicalValues.has(value),
    ),
    ...options.filter(
      value => historicalValues.has(value),
    ),
  ];
}


function historicalProjectStaffOptions(
  rows,
  field,
  separatedField,
) {
  const currentValues = new Set();
  const historicalValues = new Set();
  const separatedValues = new Set();

  for (const row of rows) {
    const value = String(row?.[field] || '').trim();

    if (!value) {
      continue;
    }

    if (row?.[separatedField] === true) {
      separatedValues.add(value);
      historicalValues.add(value);
      continue;
    }

    if (row?.projectCompleted === true) {
      historicalValues.add(value);
    } else {
      currentValues.add(value);
    }
  }

  for (const value of currentValues) {
    if (!separatedValues.has(value)) {
      historicalValues.delete(value);
    }
  }

  return historicalValues;
}


function matchesSearch(project, search) {
  const raw = String(search || '').trim();
  const term = raw.toLowerCase();

  if (!term) {
    return true;
  }

  const jobTokens = raw
    .split(/[\s,;]+/)
    .map(token => token.trim())
    .filter(Boolean);

  if (
    jobTokens.length >= 2
    && jobTokens.every(token => /^\d+$/.test(token))
  ) {
    return jobTokens.includes(
      String(project.jobNumber || '').trim()
    );
  }

  return [
    project.jobNumber,
    project.jobName,
    generalContractorDisplayText(project.generalContractors),
    project.pm,
    project.apm,
    project.pe,
    project.superintendent,
    project.streetAddress,
    project.cityStateZip,
    project.projectType,
    project.purpose,
  ]
    .filter(Boolean)
    .some(
      value => String(value)
        .toLowerCase()
        .includes(term),
    );
}


function isUnassigned(value) {
  return !String(value || '').trim();
}


function initialsFromName(name) {
  return String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(word => word.charAt(0))
    .join('')
    .toUpperCase();
}


function PMBadge({ project }) {
  const initials = String(
    project.pmInitials
    || initialsFromName(project.pm),
  ).trim();

  if (!initials) {
    return <span className="pm-badge-empty">—</span>;
  }

  const background = /^#[0-9a-f]{6}$/i.test(
    String(project.pmHexColor || '').trim(),
  )
    ? String(project.pmHexColor).trim()
    : '#4b5563';

  return (
    <div className="active-project-pm-cell">
      <span
        className="pm-initials-badge"
        title={project.pm || 'Project Manager'}
        style={{
          backgroundColor: background,
          color: teamBadgeTextColor(background),
        }}
      >
        {initials}
      </span>
    </div>
  );
}


function compareValues(aValue, bValue, type, direction) {
  const aMissing =
    aValue === null
    || aValue === undefined
    || String(aValue).trim() === '';
  const bMissing =
    bValue === null
    || bValue === undefined
    || String(bValue).trim() === '';

  if (aMissing && bMissing) {
    return 0;
  }

  if (aMissing) {
    return 1;
  }

  if (bMissing) {
    return -1;
  }

  let result = 0;

  if (type === 'number') {
    result = Number(aValue) - Number(bValue);
  } else if (type === 'date') {
    result = dateOnly(aValue).getTime()
      - dateOnly(bValue).getTime();
  } else {
    result = String(aValue).localeCompare(
      String(bValue),
      undefined,
      {
        sensitivity: 'base',
        numeric: true,
      },
    );
  }

  return direction === 'desc'
    ? -result
    : result;
}


function SortHeader({
  label,
  sortKey,
  type = 'text',
  sortState,
  onSort,
  className = '',
}) {
  const active = sortState.key === sortKey;

  return (
    <th
      className={className || undefined}
      aria-sort={
        active
          ? (
              sortState.direction === 'asc'
                ? 'ascending'
                : 'descending'
            )
          : 'none'
      }
    >
      <button
        type="button"
        className={
          active
            ? 'table-sort-button active'
            : 'table-sort-button'
        }
        onClick={() => onSort(sortKey, type)}
      >
        <span>{label}</span>
        <span
          className="table-sort-indicator"
          aria-hidden="true"
        >
          {active
            ? (
                sortState.direction === 'asc'
                  ? '↑'
                  : '↓'
              )
            : '↕'}
        </span>
      </button>
    </th>
  );
}


async function fetchProjectList(path, signal, label, {passive = false} = {}) {
  const response = await window.fetch(
    path,
    {
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      ...(passive ? {headers: {'X-Riggs-Passive-Read': '1'}} : {}),
    },
  );

  let payload = null;

  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(
      payload?.detail
      || `Unable to load ${label}.`,
    );
  }

  if (!Array.isArray(payload)) {
    throw new Error(
      `${label} returned an invalid response.`,
    );
  }

  return payload;
}


function fetchActiveProjects(signal, {fresh = false, passive = false} = {}) {
  return fetchProjectList(
    `/api/active-projects${fresh ? '?fresh=true' : ''}`,
    signal,
    'active projects',
    {passive},
  );
}


function fetchCompletedProjects(signal, {fresh = false, passive = false} = {}) {
  return fetchProjectList(
    `/api/projects/completed-directory${fresh ? '?fresh=true' : ''}`,
    signal,
    'completed projects',
    {passive},
  );
}


export async function prefetchProjectsWorkspace({
  includeActive = true,
  includeCompleted = true,
} = {}) {
  if (
    includeActive
    && !cacheIsFresh(activeProjectsCache)
  ) {
    try {
      const payload =
        await fetchActiveProjects(undefined, {passive: true});

      writeDirectoryCache(
        'active',
        payload,
      );
    } catch {
      // Background prefetch is intentionally silent.
    }
  }

  if (
    includeCompleted
    && !cacheIsFresh(completedProjectsCache)
  ) {
    try {
      const payload =
        await fetchCompletedProjects(undefined, {passive: true});

      writeDirectoryCache(
        'completed',
        payload,
      );
    } catch {
      // Background prefetch is intentionally silent.
    }
  }
}


export default function ActiveProjectsWorkspace({
  rebalanceByJobId = new Map(),
  scheduleReviewByJobId = new Map(),
  onOpenBillingProject = null,
  user,
  teamIdentityByName = null,
  onProjectDataChanged,
  setupIntent = null,
  onSetupIntentChanged = null,
  refreshApiRef,
}) {
  const gcDirectory = useGcReference(canReadGcReference(user));
  const [activeItems, setActiveItems] = useState(
    () => activeProjectsCache.items || [],
  );
  const [completedItems, setCompletedItems] = useState(
    () => completedProjectsCache.items || [],
  );
  const [showCompleted, setShowCompleted] = useState(false);
  // A verified award lands directly on Drafts, with no Projects flash.
  const [showAwaiting, setShowAwaiting] = useState(() => Boolean(setupIntent));
  const [setupRefresh, setSetupRefresh] = useState(0);
  useEffect(() => {
    if (setupIntent) {setShowAwaiting(true);setEditProjectId(null);}
  }, [setupIntent]);
  const [loading, setLoading] = useState(
    () => !Array.isArray(activeProjectsCache.items),
  );
  const [completedLoading, setCompletedLoading] = useState(false);
  const [error, setError] = useState(null);
  const [completedError, setCompletedError] = useState(null);
  const [search, setSearch] = useState('');
  const [pmFilter, setPmFilter] = useState(ALL);
  const [typeFilter, setTypeFilter] = useState(ALL);
  const [purposeFilter, setPurposeFilter] = useState(ALL);
  const [peFilter, setPeFilter] = useState(ALL);
  const [superFilter, setSuperFilter] = useState(ALL);
  const [gcFilter, setGcFilter] = useState(ALL);
  const [quickFilter, setQuickFilter] = useState(null);
  const [editProjectId, setEditProjectId] = useState(null);
  const [unnumberedItems,setUnnumberedItems]=useState([]);
  const [unnumberedError,setUnnumberedError]=useState(null);
  const unnumberedReadRef=useRef(null);
  const canReadSetupSummary = user?.canReviewProjectSetup === true;
  const canReadCreatedProjects=mayEditActiveProject(user);
  const loadUnnumbered=useCallback(async({fresh=false}={})=>{
    unnumberedReadRef.current?.abort();
    if(!canReadCreatedProjects){setUnnumberedItems([]);setUnnumberedError(null);return true;}
    const controller=new AbortController();unnumberedReadRef.current=controller;
    setUnnumberedError(null);
    try {
      const result=await readUnnumberedDirectory({signal:controller.signal,fresh});
      if(controller.signal.aborted)return false;
      setUnnumberedItems(result.items);
      if(result.partial)setUnnumberedError('Some project details are unavailable.');
      return !result.partial;
    }catch(error){
      if(!controller.signal.aborted)setUnnumberedError('Some projects could not be loaded.');
      return false;
    }
  },[canReadCreatedProjects,user?.eid]);
  useEffect(()=>{
    setUnnumberedItems([]);
    void loadUnnumbered();
    return ()=>unnumberedReadRef.current?.abort();
  },[loadUnnumbered,setupRefresh]);
  const [sortState, setSortState] = useState({
    key: 'job',
    direction: 'desc',
    type: 'text',
  });

  const activeReadRef = useRef(null);
  const completedReadRef = useRef(null);

  const loadProjects = useCallback(async ({quiet = false, passive = false} = {}) => {
    if (passive && activeReadRef.current && !activeReadRef.current.controller.signal.aborted) {
      return activeReadRef.current.promise;
    }
    activeReadRef.current?.controller.abort();
    const controller = new AbortController();
    if (!quiet) setLoading(true);
    setError(null);
    const task = (async () => {
      try {
        const payload = await fetchActiveProjects(controller.signal, {
          fresh: !passive, passive,
        });
        if (!controller.signal.aborted) {
          writeDirectoryCache('active', payload);
          setActiveItems(payload);
          return true;
        }
        return false;
      } catch (loadError) {
        if (!controller.signal.aborted && loadError?.name !== 'AbortError') {
          setError(loadError?.message || 'Unable to load active projects.');
        }
        return false;
      } finally {
        if (activeReadRef.current?.controller === controller) {
          activeReadRef.current = null;
          if (!quiet) setLoading(false);
        }
      }
    })();
    activeReadRef.current = {controller, promise: task};
    return task;
  }, []);

  const loadCompletedProjects = useCallback(async ({quiet = false, passive = false} = {}) => {
    if (passive && completedReadRef.current && !completedReadRef.current.controller.signal.aborted) {
      return completedReadRef.current.promise;
    }
    completedReadRef.current?.controller.abort();
    const controller = new AbortController();
    if (!quiet) setCompletedLoading(true);
    setCompletedError(null);
    const task = (async () => {
      try {
        const payload = await fetchCompletedProjects(controller.signal, {
          fresh: !passive, passive,
        });
        if (!controller.signal.aborted) {
          writeDirectoryCache('completed', payload);
          setCompletedItems(payload);
          return true;
        }
        return false;
      } catch (loadError) {
        if (!controller.signal.aborted && loadError?.name !== 'AbortError') {
          setCompletedError(loadError?.message || 'Unable to load completed projects.');
        }
        return false;
      } finally {
        if (completedReadRef.current?.controller === controller) {
          completedReadRef.current = null;
          if (!quiet) setCompletedLoading(false);
        }
      }
    })();
    completedReadRef.current = {controller, promise: task};
    return task;
  }, []);

  useEffect(() => () => {
    activeReadRef.current?.controller.abort();
    completedReadRef.current?.controller.abort();
  }, []);

  // One page-level Refresh control lives in the common app header.
  // The Completed toggle still determines whether completed rows are reloaded.
  useImperativeHandle(refreshApiRef, () => ({
    refresh: async () => {
      const results = await Promise.all([
        loadProjects({ quiet: false }),
        loadUnnumbered({fresh:true}),
        ...(showCompleted ? [loadCompletedProjects({ quiet: false })] : []),
        ...(canReadGcReference(user) ? [gcDirectory.refresh()] : []),
      ]);
      // GC reference is supplemental; both requested job directories must
      // complete before the header can announce successful project refresh.
      if (results.slice(0, showCompleted ? 3 : 2).some(result => result !== true)) {
        throw new Error('Unable to refresh the project directory.');
      }
      return true;
    },
  }));

  useEffect(
    () => {
      if (!shouldRevalidateOnReturn({
        loadedAt: activeProjectsCache.loadedAt,
        hasData: Array.isArray(activeProjectsCache.items),
      })) return undefined;

      void loadProjects({
        quiet: Array.isArray(activeProjectsCache.items),
        passive: true,
      });

      return undefined;
    },
    [loadProjects],
  );

  useEffect(
    () => {
      if (!showCompleted) {
        return undefined;
      }

      if (!shouldRevalidateOnReturn({
        loadedAt: completedProjectsCache.loadedAt,
        hasData: Array.isArray(completedProjectsCache.items),
      })) return undefined;

      void loadCompletedProjects({
        quiet: Array.isArray(completedProjectsCache.items),
        passive: true,
      });

      return undefined;
    },
    [loadCompletedProjects, showCompleted],
  );

  const activeDirectoryItems=useMemo(()=>[...activeItems,...(canReadCreatedProjects?unnumberedItems:[])],[activeItems,unnumberedItems,canReadCreatedProjects]);
  const items=useMemo(()=>projectDirectoryRows(activeDirectoryItems,completedItems,showCompleted),[activeDirectoryItems,completedItems,showCompleted]);
  const filters={pm:pmFilter,type:typeFilter,purpose:purposeFilter,pe:peFilter,super:superFilter,gc:gcFilter};
  const facets=useMemo(()=>{
    const text=v=>String(v||'').trim();
    const staff=field=>({values:r=>[isUnassigned(r[field])?UNASSIGNED:text(r[field])]});
    const entries=items.filter(p=>{
      if (isCompleted(p) && quickFilter) return false;
      if (quickFilter==='noPm' && !isUnassigned(p.pm)) return false;
      if (quickFilter==='noSuper' && !isUnassigned(p.superintendent)) return false;
      if (quickFilter==='noDuration' && Number.isFinite(Number(p.estimatedDurationMonths)) && Number(p.estimatedDurationMonths)>0) return false;
      if (quickFilter==='noStart' && dateOnly(p.effectiveStartDate)) return false;
      return matchesSearch(p,search) || (search.trim() && generalContractorDisplayText(p.generalContractors||p.gc).toLowerCase().includes(search.trim().toLowerCase()));
    });
    return facetRows(entries,{...filters,gc:canonicalFilterKey(gcFilter,gcDirectory.directory)},{pm:staff('pm'),pe:staff('pe'),super:staff('superintendent'),
      type:{values:r=>[text(r.projectType)]},purpose:{values:r=>[text(r.purpose)]},
      gc:{values:r=>contractorTokens(r.generalContractors||r.gc,gcDirectory.directory).map(x=>x.key),
        matches:(r,value)=>contractorFilterMatch(r.generalContractors||r.gc,value,ALL,gcDirectory.directory)}});
  },[items,search,quickFilter,gcDirectory.directory,JSON.stringify(filters)]);
  useFacetSelectionCleanup(filters,facets.selections,{pm:setPmFilter,type:setTypeFilter,purpose:setPurposeFilter,
    pe:setPeFilter,super:setSuperFilter,gc:setGcFilter},!loading && !completedLoading);
  const pmOptions=facets.options.pm.filter(v=>v!==UNASSIGNED);
  const peOptions=facets.options.pe.filter(v=>v!==UNASSIGNED);
  const superOptions=facets.options.super.filter(v=>v!==UNASSIGNED);
  const typeOptions=facets.options.type;
  const purposeOptions=facets.options.purpose;
  const gcOptions=contractorFilterOptions(facets.contexts.gc.map(r=>r.generalContractors||r.gc),gcDirectory.directory);

  const historicalPmOptions = useMemo(
    () => historicalProjectStaffOptions(
      items,
      'pm',
      'pmSeparated',
    ),
    [items],
  );

  const historicalPeOptions = useMemo(
    () => historicalProjectStaffOptions(
      items,
      'pe',
      'peSeparated',
    ),
    [items],
  );

  const historicalSuperOptions = useMemo(
    () => historicalProjectStaffOptions(
      items,
      'superintendent',
      'superintendentSeparated',
    ),
    [items],
  );

  const counts = useMemo(
    () => ({
      active: projectDirectoryRows(activeDirectoryItems).length,
      completed: projectDirectoryRows(activeDirectoryItems,completedItems,true).filter(isCompleted).length,
      noPm: projectDirectoryRows(activeDirectoryItems).filter(row => isUnassigned(row.pm)).length,
      noSuper: projectDirectoryRows(activeDirectoryItems).filter(row => isUnassigned(row.superintendent)).length,
      noDuration: projectDirectoryRows(activeDirectoryItems).filter(
        row => !Number.isFinite(Number(row.estimatedDurationMonths))
          || Number(row.estimatedDurationMonths) <= 0,
      ).length,
      noStart: projectDirectoryRows(activeDirectoryItems).filter(
        row => !dateOnly(row.effectiveStartDate),
      ).length,
    }),
    [activeDirectoryItems, completedItems],
  );

  const filteredItems = useMemo(
    () => [...facets.rows]
      .sort((a, b) => {
        const pendingOrder=comparePendingProjects(a,b);
        if(pendingOrder)return pendingOrder;
        let aValue;
        let bValue;

        switch (sortState.key) {
          case 'project':
            aValue = a.jobName;
            bValue = b.jobName;
            break;
          case 'gc':
            aValue = generalContractorDisplayText(a.generalContractors);
            bValue = generalContractorDisplayText(b.generalContractors);
            break;
          case 'pm':
            aValue = a.pm;
            bValue = b.pm;
            break;
          case 'team':
            aValue = [a.pm, a.pe, a.apm, a.superintendent]
              .filter(Boolean)
              .join(' ');
            bValue = [b.pm, b.pe, b.apm, b.superintendent]
              .filter(Boolean)
              .join(' ');
            break;
          case 'type':
            aValue = a.projectType;
            bValue = b.projectType;
            break;
          case 'purpose':
            aValue = a.purpose;
            bValue = b.purpose;
            break;
          case 'start':
            aValue = a.effectiveStartDate;
            bValue = b.effectiveStartDate;
            break;
          case 'complete':
            aValue = a.projectedCompletionDate;
            bValue = b.projectedCompletionDate;
            break;
          case 'contract':
            aValue = a.setupId&&a.jobListId==null?a.operationalContractAmount:a.totalContractAmount;
            bValue = b.setupId&&b.jobListId==null?b.operationalContractAmount:b.totalContractAmount;
            break;
          case 'squareFootage':
            aValue = a.squareFootage;
            bValue = b.squareFootage;
            break;
          case 'cubicYards':
            aValue = a.cubicYards;
            bValue = b.cubicYards;
            break;
          case 'job':
          default:
            aValue = a.jobNumber;
            bValue = b.jobNumber;
            break;
        }

        const blankJobComparison = sortState.key === 'job' ? compareBlankJobNumbers(aValue,bValue,sortState.direction) : null;
        const comparison = blankJobComparison ?? compareValues(
          aValue,
          bValue,
          sortState.type,
          sortState.direction,
        );

        if (comparison !== 0) {
          return comparison;
        }

        return compareValues(
          a.jobNumber,
          b.jobNumber,
          'text',
          'desc',
        );
      }),
    [
      facets,
      peFilter,
      pmFilter,
      purposeFilter,
      quickFilter,
      search,
      sortState,
      superFilter,
      typeFilter,
      gcDirectory.directory,
    ],
  );

  function toggleQuickFilter(value) {
    setQuickFilter(
      current => current === value
        ? null
        : value,
    );
  }

  function changeSort(key, type) {
    setSortState(current => {
      if (current.key === key) {
        return {
          key,
          type,
          direction:
            current.direction === 'asc'
              ? 'desc'
              : 'asc',
        };
      }

      return {
        key,
        type,
        direction:
          key === 'job'
          || key === 'contract'
          || type === 'date'
            ? 'desc'
            : 'asc',
      };
    });
  }

  function exportProjectDirectory() {
    const {headers, rows} = buildProjectDirectoryDataDump(filteredItems, {
      canViewMargin: String(user?.appRole || '').toUpperCase() === 'ADMIN',
    });
    downloadCsv(
      `riggs-projects-${showCompleted ? 'including-completed' : 'active'}-filtered.csv`,
      headers,
      rows,
    );
  }

  function clearFilters() {
    setSearch('');
    setPmFilter(ALL);
    setTypeFilter(ALL);
    setPurposeFilter(ALL);
    setPeFilter(ALL);
    setSuperFilter(ALL);
    setGcFilter(ALL);
    setQuickFilter(null);
  }

  const selectedProject =
    items.find(
      project => projectDirectoryKey(project) === editProjectId,
    ) || null;

  const role = String(
    user?.appRole || '',
  ).toUpperCase();
  const canEdit = ['ADMIN','OPERATIONS','MANAGEMENT_ADMIN'].includes(role);
  const canEditMetrics = ['ADMIN','OPERATIONS','MANAGEMENT_ADMIN'].includes(role);
  const managementPreview = false; // numbered ordinary fields are now role-authorized
  const canAuthorSetup = mayAuthor(user);

  return (
    <main className={`page-shell active-projects-workspace${managementPreview ? ' management-admin-preview' : ''}`}>
      {managementPreview && (
        <div className="management-preview-notice" role="note">
          <strong>PROJECT REVIEW</strong>
          <span>Eligible numbered project information and metrics are editable; specialized workflows retain their permissions.</span>
        </div>
      )}
      <div className="page-heading bid-log-workspace-heading">
        <div>
          <div className="eyebrow">
            PROJECTS
          </div>
          <h1>Active Projects</h1>
          <p>
            Projects, team and schedule.
          </p>
        </div>

{!showAwaiting && (
          <div className="bid-log-heading-actions">
            <div className="bid-log-workspace-count">
              <span>SHOWING</span>
              <strong>{filteredItems.length}</strong>
              <small>of {items.length} projects in view</small>
            </div>
          </div>
        )}
      </div>

      {showAwaiting && canReadSetupSummary && (
        <div className="project-setup-back-nav">
          <button type="button" className="secondary-button" onClick={() => setShowAwaiting(false)}>
            Projects
          </button>
        </div>
      )}
      {canReadSetupSummary && setupIntent && (canAuthorSetup || Boolean(setupIntent.setupId)) && <ProjectSetupEditor
        key={setupIntent.setupId || `award:${setupIntent.originalBidLogId}`}
        intent={setupIntent} user={user}
        onLeave={() => {onSetupIntentChanged?.(null);setShowAwaiting(true);setSetupRefresh(v=>v+1);}}
        onSaved={() => setSetupRefresh(v=>v+1)}
        onCreated={() => {
          onSetupIntentChanged?.(null);setShowAwaiting(false);setShowCompleted(false);
          setSearch('');setPmFilter(ALL);setTypeFilter(ALL);setPurposeFilter(ALL);setPeFilter(ALL);setSuperFilter(ALL);setGcFilter(ALL);setQuickFilter(null);
          void loadUnnumbered({fresh:true});
        }} />}
      {showAwaiting && canReadSetupSummary ? <ProjectSetupAwaitingPanel key={setupRefresh}
        onResume={onSetupIntentChanged ? setupId => onSetupIntentChanged({setupId}) : null} /> : <>

      <section className="bid-log-summary-grid active-project-summary-grid">
        <button
          type="button"
          className={
            quickFilter === null
              ? 'bid-log-summary-card active'
              : 'bid-log-summary-card'
          }
          onClick={() => setQuickFilter(null)}
        >
          <span className="bid-log-summary-icon">
            <SummaryIcon name="active" />
          </span>
          <span className="bid-log-summary-label">Active Projects</span>
          <strong>{counts.active}</strong>
          <small>Current non-completed projects</small>
        </button>

        <button
          type="button"
          className={
            quickFilter === 'noPm'
              ? 'bid-log-summary-card active'
              : 'bid-log-summary-card'
          }
          onClick={() => toggleQuickFilter('noPm')}
        >
          <span className="bid-log-summary-icon">
            <SummaryIcon name="pm" />
          </span>
          <span className="bid-log-summary-label">No PM</span>
          <strong>{counts.noPm}</strong>
          <small>Project manager unassigned</small>
        </button>

        <button
          type="button"
          className={
            quickFilter === 'noSuper'
              ? 'bid-log-summary-card active'
              : 'bid-log-summary-card'
          }
          onClick={() => toggleQuickFilter('noSuper')}
        >
          <span className="bid-log-summary-icon">
            <SummaryIcon name="super" />
          </span>
          <span className="bid-log-summary-label">No Superintendent</span>
          <strong>{counts.noSuper}</strong>
          <small>Current staffing missing</small>
        </button>

        <button
          type="button"
          className={
            quickFilter === 'noDuration'
              ? 'bid-log-summary-card active'
              : 'bid-log-summary-card'
          }
          onClick={() => toggleQuickFilter('noDuration')}
        >
          <span className="bid-log-summary-icon">
            <SummaryIcon name="duration" />
          </span>
          <span className="bid-log-summary-label">Missing Duration</span>
          <strong>{counts.noDuration}</strong>
          <small>Needed for projected completion</small>
        </button>

        <button
          type="button"
          className={
            quickFilter === 'noStart'
              ? 'bid-log-summary-card active'
              : 'bid-log-summary-card'
          }
          onClick={() => toggleQuickFilter('noStart')}
        >
          <span className="bid-log-summary-icon">
            <SummaryIcon name="start" />
          </span>
          <span className="bid-log-summary-label">Missing Start</span>
          <strong>{counts.noStart}</strong>
          <small>No effective project start</small>
        </button>
      </section>

      <section className="panel bid-log-workspace-filters">
        <div className="bid-log-filter-toolbar active-project-filter-toolbar">
          <div className="active-project-view-controls" role="group" aria-label="Project views">
            <button
              type="button"
              className={`project-directory-completed-toggle${showCompleted ? ' active' : ''}`}
              aria-pressed={showCompleted}
              onClick={() => setShowCompleted(current => !current)}
            >
              <span className="project-directory-completed-dot" aria-hidden="true" />
              Completed
            </button>
            {canReadSetupSummary && (
              <button
                type="button"
                className="project-directory-completed-toggle project-setup-view-toggle"
                aria-pressed={showAwaiting}
                onClick={() => { setEditProjectId(null); setShowAwaiting(true); }}
              >
                <span className="project-directory-completed-dot" aria-hidden="true" />
                Drafts
              </button>
            )}
          </div>
          <div className="active-project-filter-actions">
            <button
              type="button"
              className="secondary-button projected-export-button"
              onClick={exportProjectDirectory}
              disabled={loading || (showCompleted && completedLoading) || Boolean(error)
                || (showCompleted && Boolean(completedError)) || !filteredItems.length}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={clearFilters}
            >
              Clear Filters
            </button>
          </div>
        </div>

        <div className="bid-log-filter-grid active-project-filter-grid">
          <label className="filter-field">
            <span>Search Project / GC / Team</span>
            <input
              type="search"
              value={search}
              placeholder="Job #s, project, GC, team, location…"
              onChange={event => setSearch(event.target.value)}
            />
          </label>

          <label className="filter-field">
            <span>PM</span>
            <select
              value={pmFilter}
              onChange={event => setPmFilter(event.target.value)}
            >
              <option value={ALL}>All PMs</option>
              {facets.options.pm.includes(UNASSIGNED) && (<option value={UNASSIGNED}>Unassigned</option>)}
              {historicalLastOptions(
                pmOptions,
                historicalPmOptions,
              ).map(value => {
                const historical =
                  historicalPmOptions.has(value);

                return (
                  <option
                    key={value}
                    value={value}
                    style={
                      historical
                        ? { color: 'var(--warning)' }
                        : undefined
                    }
                  >
                    {value}
                    {historical ? ' · Historical' : ''}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="filter-field">
            <span>Project Type</span>
            <select
              value={typeFilter}
              onChange={event => setTypeFilter(event.target.value)}
            >
              <option value={ALL}>All Types</option>
              {typeOptions.map(value => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>

          <label className="filter-field">
            <span>Purpose</span>
            <select
              value={purposeFilter}
              onChange={event => setPurposeFilter(event.target.value)}
            >
              <option value={ALL}>All Purposes</option>
              {purposeOptions.map(value => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>

          <label className="filter-field">
            <span>PE</span>
            <select
              value={peFilter}
              onChange={event => setPeFilter(event.target.value)}
            >
              <option value={ALL}>All PEs</option>
              {facets.options.pe.includes(UNASSIGNED) && (<option value={UNASSIGNED}>Unassigned</option>)}
              {historicalLastOptions(
                peOptions,
                historicalPeOptions,
              ).map(value => {
                const historical =
                  historicalPeOptions.has(value);

                return (
                  <option
                    key={value}
                    value={value}
                    style={
                      historical
                        ? { color: 'var(--warning)' }
                        : undefined
                    }
                  >
                    {value}
                    {historical ? ' · Historical' : ''}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="filter-field">
            <span>Superintendent</span>
            <select
              value={superFilter}
              onChange={event => setSuperFilter(event.target.value)}
            >
              <option value={ALL}>All Superintendents</option>
              {facets.options.super.includes(UNASSIGNED) && (<option value={UNASSIGNED}>Unassigned</option>)}
              {historicalLastOptions(
                superOptions,
                historicalSuperOptions,
              ).map(value => {
                const historical =
                  historicalSuperOptions.has(value);

                return (
                  <option
                    key={value}
                    value={value}
                    style={
                      historical
                        ? { color: 'var(--warning)' }
                        : undefined
                    }
                  >
                    {value}
                    {historical ? ' · Historical' : ''}
                  </option>
                );
              })}
            </select>
          </label>
          <label className="filter-field"><span>General Contractor</span>
            <select value={gcFilter} onChange={event=>setGcFilter(event.target.value)}>
              <option value={ALL}>All General Contractors</option>
              {gcOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>

        <div className="active-project-filter-note bid-log-read-only-note">
          {canEdit
            ? 'Click any row to edit project information.'
            : canEditMetrics ? 'Click a row to view project information or edit project metrics.' : 'Click any row to view project information.'}
        </div>
      </section>

      {unnumberedError && canReadCreatedProjects && <div className="bid-edit-message error active-project-list-error"><span>{unnumberedError}</span><button type="button" className="secondary-button" onClick={()=>void loadUnnumbered()}>Retry</button></div>}
      {error && (
        <div className="bid-edit-message error active-project-list-error">
          <span>{error}</span>
          <button
            type="button"
            className="secondary-button"
            onClick={() => loadProjects({ quiet: false })}
          >
            Retry
          </button>
        </div>
      )}

      {completedError && showCompleted && (
        <div className="bid-edit-message error active-project-list-error">
          <span>{completedError}</span>
          <button
            type="button"
            className="secondary-button"
            onClick={() => loadCompletedProjects({ quiet: false })}
          >
            Retry Completed
          </button>
        </div>
      )}

      <section className="panel bid-log-list-card active-project-list-card">
        <div className="bid-log-list-heading">
          <div>
            <span className="section-kicker">PROJECT LIST</span>
            <h2>Projects</h2>
          </div>
          <span className="bid-log-read-only-note">
            {loading
              ? 'Loading…'
              : `${filteredItems.length} shown`}
          </span>
        </div>

        <div className="bid-log-table-wrap active-project-table-wrap">
          <table className="bid-log-table active-project-table">
            <thead>
              <tr>
                <SortHeader
                  label="Job #"
                  sortKey="job"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="Project"
                  sortKey="project"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="GC"
                  sortKey="gc"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="Team"
                  sortKey="team"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="Type"
                  sortKey="type"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="Purpose"
                  sortKey="purpose"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="Start"
                  sortKey="start"
                  type="date"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="Est. Complete"
                  sortKey="complete"
                  type="date"
                  sortState={sortState}
                  onSort={changeSort}
                />
                <SortHeader
                  label="Contract"
                  sortKey="contract"
                  type="number"
                  sortState={sortState}
                  onSort={changeSort}
                  className="numeric"
                />
                <SortHeader
                  label="SF"
                  sortKey="squareFootage"
                  type="number"
                  sortState={sortState}
                  onSort={changeSort}
                  className="numeric"
                />
                <SortHeader
                  label="CY"
                  sortKey="cubicYards"
                  type="number"
                  sortState={sortState}
                  onSort={changeSort}
                  className="numeric"
                />
              </tr>
            </thead>

            <tbody>
              {!loading && filteredItems.map(project => (
                <tr
                  key={projectDirectoryKey(project)}
                  className="bid-log-data-row active-project-data-row"
                  tabIndex="0"
                  onClick={() => setEditProjectId(projectDirectoryKey(project))}
                  onKeyDown={event => {
                    if (
                      event.key === 'Enter'
                      || event.key === ' '
                    ) {
                      event.preventDefault();
                      setEditProjectId(projectDirectoryKey(project));
                    }
                  }}
                >
                  <td className="active-project-job-cell">
                    <strong>{project.setupId&&project.jobListId==null?'Pending':displayValue(project.jobNumber)}</strong>
                  </td>

                  <td className="active-project-name-cell">
                    <div className="active-project-name-line">
                      <strong
                        className="project-title-ellipsis"
                        title={displayValue(project.jobName)}
                      >
                        {displayValue(project.jobName)}
                      </strong>
                      {!project.projectCompleted && rebalanceByJobId.has(String(project.jobListId)) && (
                        <span className="balance-review-status-stack">
                          <ForecastBalanceFlag
                            review={rebalanceByJobId.get(String(project.jobListId))}
                            onClick={onOpenBillingProject
                              ? event => {event.stopPropagation(); onOpenBillingProject(project.jobListId);}
                              : null}
                          />
                          <BalanceReviewAmount review={rebalanceByJobId.get(String(project.jobListId))} />
                        </span>
                      )}
                      {!project.projectCompleted && (
                        <ScheduleReviewFlag
                          review={scheduleReviewByJobId.get(String(project.jobListId))}
                          onClick={onOpenBillingProject
                            ? event => {event.stopPropagation(); onOpenBillingProject(project.jobListId);}
                            : null}
                        />
                      )}
                      {project.projectCompleted && (
                        <span className="project-status-pill completed">
                          Completed
                        </span>
                      )}
                    </div>
                    <span>
                      {[project.streetAddress, project.cityStateZip]
                        .filter(Boolean)
                        .join(' · ') || (
                          project.projectCompleted
                            ? `Completed ${dateLabel(project.dateCompleted)}`
                            : 'Location TBD'
                        )}
                    </span>
                  </td>

                  <td className="active-project-gc-cell">
                    <GeneralContractorDisplay
                      value={project.generalContractors}
                    />
                  </td>

                  <td className="active-project-team-cell project-team-badge-column">
                    <ProjectTeamBadges
                      teamIdentityByName={teamIdentityByName}
                      pm={project.pm}
                      pmInitials={project.pmInitials}
                      pmHexColor={project.pmHexColor}
                      pe={project.pe}
                      apm={project.apm}
                      superintendent={project.superintendent}
                    />
                  </td>

                  <td>{displayValue(project.projectType)}</td>
                  <td>{displayValue(project.purpose)}</td>

                  <td className="active-project-date-cell">
                    {dateLabel(project.effectiveStartDate)}
                  </td>

                  <td className="active-project-date-cell">
                    {dateLabel(project.projectedCompletionDate)}
                  </td>

                  <td className="numeric active-project-contract-cell">
                    {project.setupId&&project.jobListId==null ? <span title="JIS contract amount"><MoneyValue value={project.operationalContractAmount}/></span> : <MoneyValue value={project.totalContractAmount} />}
                  </td>

                  <td className="numeric active-project-quantity-cell">
                    {quantityLabel(project.squareFootage)}
                  </td>

                  <td className="numeric active-project-quantity-cell">
                    {quantityLabel(project.cubicYards)}
                  </td>
                </tr>
              ))}

              {!loading && !filteredItems.length && (
                <tr>
                  <td colSpan="12" className="empty-cell">
                    No projects match the current filters.
                  </td>
                </tr>
              )}

              {loading && (
                <tr>
                  <td colSpan="12" className="empty-cell">
                    Loading projects…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      </>}

      <ActiveProjectEditDrawer
        jobListId={selectedProject?.jobListId}
        setupId={selectedProject?.jobListId==null?selectedProject?.setupId:null}
        projectSummary={selectedProject}
        user={user}
        onClose={() => setEditProjectId(null)}
        onRefresh={()=>Promise.all([loadProjects({quiet:true}),loadUnnumbered({fresh:true}),...(showCompleted?[loadCompletedProjects({quiet:true})]:[])])}
        onSaved={() => {
          void Promise.resolve().then(() => onProjectDataChanged?.()).catch(() => {});
          void loadProjects({ quiet: true });
          void loadUnnumbered();
          if (showCompleted) {
            void loadCompletedProjects({ quiet: true });
          }
        }}
      />
    </main>
  );
}
