import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Bell, Check, ChevronDown, Crosshair, Info, MapPin, Pencil, Plus, RefreshCw, X } from 'lucide-react'
import AddHome from './AddHome'
import { accessForListings, chainColor, dailyKinds, indexTransit, nearLine, shownPlaces, type PlaceChoices } from './access'
import { fetchAlertSearches, fetchChains, fetchCoverage, fetchJourneys, fetchLines, fetchListings, fetchParks, fetchPois, fetchReach, fetchRoute, fetchTrips, placeAt, removeHome, type AlertSearch } from './api'
import { distanceKm, estimateMinutes, inBounds, loadedArea, walkingMinutes } from './geo'
import { altModes, countsBedrooms, kindLabels, modeLabels, modeVerbs, money, timeAgo } from './format'
import { REACH_OPTIONS, placeCategories, transitModes, type PlaceCategory, type ReachMinutes } from './layers'
import LayerLegend from './LayerLegend'
import LineBadge from './LineBadge'
import ListingCard, { modeIcons, placeIcons } from './ListingCard'
import ListingDetail from './ListingDetail'
import { mergeNetwork } from './network'
import PlaceSearch from './PlaceSearch'
import Popover from './Popover'
import SheetHandle, { type Sheet } from './SheetHandle'
import { savedStatuses, useSavedHomes, useStoredState, type SavedStatus } from './storage'
import type { Coordinates, DailyPlace, HousingSource, ImportedHome, JourneySlot, LineSet, Listing, ListingKind, ParkPolygon, Place, PlaceTrip, Poi, ReachArea, Route, TransitMode, TravelMode, Trip } from './types'

const mapModule = import('./MapView')
const MapView = lazy(() => mapModule)
const noLines: LineSet = { features: [], stops: [] }

const LONDON: Place = { id: 'default-london', name: 'London', detail: 'Greater London, United Kingdom', coordinates: [-0.1276, 51.5072], city: 'London', countryCode: 'GB' }
const travelModes: TravelMode[] = ['walk', 'bike', 'quiet', 'transit', 'car']
const listingKinds: ListingKind[] = ['room', 'studio', 'apartment', 'house']
type Sort = 'trip' | 'rent' | 'size' | 'rail' | 'food'
const sorts: { id: Sort, label: string }[] = [{ id: 'trip', label: 'Shortest trip' }, { id: 'rent', label: 'Lowest rent' }, { id: 'size', label: 'Most space' }, { id: 'rail', label: 'Nearest rail' }, { id: 'food', label: 'Most local food' }]
const BUDGET_MIN = 500
const BUDGET_MAX = 6000
const BUDGET_STEP = 100
const PAGE_SIZE = 50

interface Housing { state: 'loading' | 'ready' | 'error', listings: Listing[], sources: HousingSource[], updatedAt: number | null, message: string, currency: string }
const emptyHousing: Housing = { state: 'loading', listings: [], sources: [], updatedAt: null, message: '', currency: 'CHF' }

const isPoint = (value: unknown) => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
const isPlace = (value: unknown) => Boolean(value) && typeof value === 'object' && isPoint((value as Place).coordinates) && typeof (value as Place).name === 'string'
const isList = <T,>(options: readonly T[]) => (value: unknown) => Array.isArray(value) && value.every((item) => options.includes(item as T))
const oneOf = <T,>(options: readonly T[]) => (value: unknown) => options.includes(value as T)
// Each place costs a routing call for up to 500 homes, a reach area and four TfL journeys per home opened.
const MAX_PLACES = 4
const placeKey = (place: Place) => place.coordinates.map((value) => value.toFixed(4)).join(',')
// Before several places, the one daily place was stored on its own.
const legacyPlaces = (() => {
  try { const value = JSON.parse(localStorage.getItem('houser.anchor') ?? 'null'); return isPlace(value) ? [value as Place] : [] } catch { return [] }
})()
// The longest trip decides: a home is only as close as its furthest daily place.
const longest = (trips: PlaceTrip[]) => trips.length && trips.every(({ trip }) => trip)
  ? trips.reduce((worst, { trip }) => trip!.minutes > worst.minutes ? trip! : worst, trips[0].trip!) : null
// A home sent by the bookmarklet arrives as ?import=<json> (see server/bookmarklet.mjs).
const importedHome = (() => {
  try {
    const value = JSON.parse(new URLSearchParams(window.location.search).get('import') ?? 'null')
    return value && typeof value === 'object' && typeof value.source === 'string' ? value as ImportedHome : null
  } catch { return null }
})()
const defaultChoices: PlaceChoices = { supermarket: { hidden: [], walk: false }, gym: { hidden: [], walk: false } }
const isChoices = (value: unknown) => Boolean(value) && typeof value === 'object' && dailyKinds.every((kind) => {
  const choice = (value as PlaceChoices)[kind]
  return Boolean(choice) && typeof choice.walk === 'boolean' && Array.isArray(choice.hidden) && choice.hidden.every((chain) => typeof chain === 'string')
})

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

export default function App() {
  const [city, setCity] = useStoredState<Place>('houser.city', LONDON, isPlace)
  const [recentCities, setRecentCities] = useStoredState<Place[]>('houser.cities', [], (value) => Array.isArray(value) && value.every(isPlace))
  const [anchors, setAnchors] = useStoredState<Place[]>('houser.anchors', legacyPlaces, (value) => Array.isArray(value) && value.length <= MAX_PLACES
    && value.every((place) => isPlace(place) && distanceKm((place as Place).coordinates, city.coordinates) <= 60))
  const [mode, setMode] = useStoredState<TravelMode>('houser.mode', 'bike', oneOf(travelModes))
  const [minutes, setMinutes] = useStoredState<ReachMinutes>('houser.minutes', 30, oneOf(REACH_OPTIONS))
  const [budget, setBudget] = useStoredState<number | null>('houser.budget', null, (value) => value === null || (typeof value === 'number' && value > 0))
  const [minRooms, setMinRooms] = useStoredState('houser.rooms', 0, oneOf([0, 2, 3, 4]))
  const [kinds, setKinds] = useStoredState<ListingKind[]>('houser.kinds', [], isList(listingKinds))
  const [sort, setSort] = useStoredState<Sort>('houser.sort', 'trip', oneOf(sorts.map((item) => item.id)))
  const [lineModes, setLineModes] = useStoredState<TransitMode[]>('houser.lines.v2', ['train', 'metro', 'tram'], isList(transitModes.map((item) => item.id)))
  const [places, setPlaces] = useStoredState<PlaceCategory[]>('houser.places.v2', ['parks'], isList(placeCategories.map((item) => item.id)))
  const [placeChoices, setPlaceChoices] = useStoredState<PlaceChoices>('houser.chains', defaultChoices, isChoices)

  const [housing, setHousing] = useState<Housing>(emptyHousing)
  const [coverage, setCoverage] = useState<string[]>([])
  const [rail, setRail] = useState<LineSet | null>(null)
  const [bus, setBus] = useState<LineSet | null>(null)
  const [chains, setChains] = useState<DailyPlace[] | null>(null)
  const [pois, setPois] = useState<Poi[] | null>(null)
  const [parks, setParks] = useState<ParkPolygon[] | null>(null)
  const [shownCount, setShownCount] = useState(PAGE_SIZE)
  const [transitState, setTransitState] = useState<'loading' | 'ready' | 'error'>('loading')
  // Keyed by placeKey, then (for trips) by listing id.
  const [trips, setTrips] = useState<Record<string, Record<string, Trip>>>({})
  const [tripsLoading, setTripsLoading] = useState(false)
  const [reach, setReach] = useState<Record<string, ReachArea>>({})
  const [routes, setRoutes] = useState<Record<string, Route>>({})
  const [altRoute, setAltRoute] = useState<Route | null>(null)
  const [journeys, setJourneys] = useState<Record<string, JourneySlot[]>>({})
  // ?home=<id> opens that home, e.g. from a Telegram bot reply.
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('home'))
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [lineFilter, setLineFilter] = useState<number | null>(null)
  const [tab, setTab] = useState<'homes' | 'saved'>('homes')
  const [savedFilter, setSavedFilter] = useState<SavedStatus | 'all'>('all')
  // Which place a map pick or search sets: an index into anchors, or anchors.length for a new one.
  const [picking, setPicking] = useState<number | null>(null)
  const [editingAnchor, setEditingAnchor] = useState<number | null>(null)
  const [imported, setImported] = useState<ImportedHome | null>(importedHome)
  const [adding, setAdding] = useState(Boolean(importedHome))
  const [choosingCity, setChoosingCity] = useState(false)
  const [tripOpen, setTripOpen] = useState(false)
  const [notice, setNotice] = useState<{ text: string, undo: () => void } | null>(null)
  // Drop ?import= so a reload doesn't fill the form again.
  useEffect(() => { if (window.location.search) window.history.replaceState(null, '', window.location.pathname) }, [])
  const [sheet, setSheet] = useState<Sheet>('half')
  const { saved, toggle, update: updateSaved, restore, adoptLegacy } = useSavedHomes()
  const isMobile = useMedia('(max-width: 760px)')
  const dark = useMedia('(prefers-color-scheme: dark)')
  const housingRequest = useRef(0)
  const listScroll = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)

  const loadHousing = useCallback((signal?: AbortSignal) => {
    const request = ++housingRequest.current
    setHousing(emptyHousing)
    fetchListings(city, signal ?? new AbortController().signal).then((data) => {
      if (request !== housingRequest.current) return
      const currency = data.currency ?? 'CHF'
      if (data.mode === 'live') setHousing({ state: 'ready', listings: data.listings ?? [], sources: data.sources ?? [], updatedAt: data.updatedAt ?? null, message: data.reason ?? '', currency })
      else setHousing({ state: 'error', listings: [], sources: data.sources ?? [], updatedAt: null, message: data.reason || 'Homes are unavailable right now.', currency })
    }).catch((error: unknown) => {
      if (request !== housingRequest.current || signal?.aborted) return
      setHousing((current) => ({ ...current, state: 'error', message: error instanceof Error ? error.message : 'Housing sources are unavailable right now.' }))
    })
  }, [city])

  useEffect(() => {
    const controller = new AbortController()
    fetchCoverage(controller.signal).then((data) => setCoverage(data.countries)).catch(() => {})
    return () => controller.abort()
  }, [])

  // Rightmove and OpenRent searches matching the filters, to save as alerts there (UK only).
  const [alertSearches, setAlertSearches] = useState<AlertSearch[]>([])
  useEffect(() => {
    if (city.countryCode !== 'GB') { setAlertSearches([]); return }
    const controller = new AbortController()
    // Houser's rooms count the living room: 3+ rooms is 2+ bedrooms.
    fetchAlertSearches(city.city ?? city.name, budget, minRooms ? minRooms - 1 : 0, controller.signal).then((data) => setAlertSearches(data.searches)).catch(() => {})
    return () => controller.abort()
  }, [city, budget, minRooms])

  useEffect(() => {
    const controller = new AbortController()
    loadHousing(controller.signal)
    setShownCount(PAGE_SIZE)
    return () => controller.abort()
  }, [loadHousing])

  useEffect(() => { if (housing.listings.length) adoptLegacy(housing.listings) }, [housing.listings, adoptLegacy])

  const cityKey = city.coordinates.join(',')
  useEffect(() => {
    const controller = new AbortController()
    setRail(null)
    setBus(null)
    setChains(null)
    setPois(null)
    setParks(null)
    setTransitState('loading')
    fetchLines('rail', city.coordinates, controller.signal).then((data) => { setRail(data); setTransitState('ready') })
      .catch(() => { if (!controller.signal.aborted) setTransitState('error') })
    fetchChains(city.coordinates, controller.signal).then(setChains).catch(() => {})
    return () => controller.abort()
  }, [cityKey])

  const needBus = lineModes.includes('bus')
  useEffect(() => {
    if (!needBus || bus) return
    const controller = new AbortController()
    fetchLines('bus', city.coordinates, controller.signal).then(setBus).catch(() => {})
    return () => controller.abort()
  }, [cityKey, needBus, bus === null])

  // Places load whatever the map shows: local food shops are counted for every home.
  useEffect(() => {
    if (pois) return
    const controller = new AbortController()
    fetchPois(city.coordinates, controller.signal).then(setPois).catch(() => {})
    return () => controller.abort()
  }, [cityKey, pois === null])

  const showParks = places.includes('parks')
  useEffect(() => {
    if (!showParks || parks) return
    const controller = new AbortController()
    fetchParks(city.coordinates, controller.signal).then(setParks).catch(() => {})
    return () => controller.abort()
  }, [cityKey, showParks, parks === null])

  const transit = useMemo(() => rail || chains ? mergeNetwork(rail ?? noLines, bus, chains, pois) : null, [rail, bus, chains, pois])

  const anchorsKey = anchors.map(placeKey).join('|')
  const anchor = anchors[0] ?? null
  const listingsKey = useMemo(() => housing.listings.map((listing) => listing.id).join('|'), [housing.listings])

  useEffect(() => {
    setTrips({})
    setTripsLoading(false)
    if (!anchors.length || mode === 'transit' || !housing.listings.length) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setTripsLoading(true)
      Promise.all(anchors.map((place) => {
        const list = [...housing.listings].sort((a, b) => distanceKm(a.coordinates, place.coordinates) - distanceKm(b.coordinates, place.coordinates)).slice(0, 500)
        return fetchTrips(mode, place.coordinates, list.map((listing) => listing.coordinates), controller.signal).then(({ durations, distances }) => {
          const next: Record<string, Trip> = {}
          list.forEach((listing, index) => {
            const seconds = durations[index]
            if (seconds != null) next[listing.id] = { minutes: Math.max(1, Math.round(seconds / 60)), km: distances[index], routed: true }
          })
          if (!controller.signal.aborted) setTrips((current) => ({ ...current, [placeKey(place)]: next }))
        }).catch(() => {})
      })).finally(() => { if (!controller.signal.aborted) setTripsLoading(false) })
    }, 200)
    return () => { clearTimeout(timer); controller.abort() }
  }, [anchorsKey, mode, listingsKey])

  useEffect(() => {
    setReach({})
    if (!anchors.length || mode === 'transit') return
    const controller = new AbortController()
    for (const place of anchors) fetchReach(mode, place.coordinates, controller.signal)
      .then((area) => { if (!controller.signal.aborted) setReach((current) => ({ ...current, [placeKey(place)]: area })) }).catch(() => {})
    return () => controller.abort()
  }, [anchorsKey, mode])

  const selected = useMemo(() => housing.listings.find((listing) => listing.id === selectedId) ?? (selectedId ? saved[selectedId]?.listing : undefined) ?? null, [housing.listings, selectedId, saved])

  useEffect(() => {
    setRoutes({})
    setAltRoute(null)
    if (!selected || !anchor || mode === 'transit') return
    const controller = new AbortController()
    for (const place of anchors) fetchRoute(mode, selected.coordinates, place.coordinates, controller.signal)
      .then((route) => { if (!controller.signal.aborted) setRoutes((current) => ({ ...current, [placeKey(place)]: route })) }).catch(() => {})
    // A bike trip shows the other bike setting too, so fast and quiet can be compared on one card (first place only).
    const other = altModes[mode]
    if (other) fetchRoute(other, selected.coordinates, anchor.coordinates, controller.signal).then(setAltRoute).catch(() => {})
    return () => controller.abort()
  }, [selected?.id, anchorsKey, mode])

  useEffect(() => {
    setJourneys({})
    // TfL plans London journeys, National Rail included; elsewhere transit stays a distance estimate.
    if (!selected || !anchors.length || city.countryCode !== 'GB') return
    const controller = new AbortController()
    for (const place of anchors) fetchJourneys(selected.coordinates, place.coordinates, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setJourneys((current) => ({ ...current, [placeKey(place)]: result.slots })) }).catch(() => {})
    return () => controller.abort()
  }, [selected?.id, anchorsKey, city.countryCode])

  const accessIndex = useMemo(() => transit ? indexTransit(transit) : null, [transit])
  const access = useMemo(() => accessForListings(housing.listings, accessIndex, placeChoices), [housing.listings, accessIndex, placeChoices])
  const dailyPlaces = useMemo(() => accessIndex ? shownPlaces(accessIndex, placeChoices) : [], [accessIndex, placeChoices])
  const walkLimits = dailyKinds.filter((kind) => placeChoices[kind].walk)
  const walkLimited = walkLimits.length > 0
  const tripsOf = useCallback((listing: Listing): PlaceTrip[] => anchors.map((place) => ({ name: place.name,
    trip: distanceKm(listing.coordinates, place.coordinates) > 80 ? null
      : trips[placeKey(place)]?.[listing.id] ?? { minutes: estimateMinutes(listing.coordinates, place.coordinates, mode), routed: false } })), [anchors, trips, mode])
  const tripOf = useCallback((listing: Listing) => longest(tripsOf(listing)), [tripsOf])

  const area = useMemo(() => loadedArea(city.coordinates), [city.coordinates[0], city.coordinates[1]])
  const matching = useMemo(() => housing.listings.filter((listing) =>
    inBounds(listing.coordinates, area) &&
    (budget == null || listing.price <= budget) &&
    (!minRooms || (listing.kind !== 'room' && (listing.rooms ?? (listing.kind === 'studio' ? 1 : listing.bedrooms != null ? listing.bedrooms + 1 : minRooms)) >= minRooms)) &&
    (!kinds.length || (listing.kind != null && kinds.includes(listing.kind))) &&
    (lineFilter == null || !accessIndex || nearLine(listing.coordinates, lineFilter, accessIndex)) &&
    (!accessIndex || walkLimits.every((kind) => {
      const place = access.get(listing.id)?.nearest[kind]
      return Boolean(place && walkingMinutes(place.km) <= 10)
    }))), [housing.listings, area, budget, minRooms, kinds, lineFilter, accessIndex, access, walkLimits.join()])
  const reachCounts = useMemo(() => REACH_OPTIONS.map((limit) => matching.filter((listing) => (tripOf(listing)?.minutes ?? Infinity) <= limit).length), [matching, tripOf])
  const visible = useMemo(() => {
    const shown = anchor ? matching.filter((listing) => (tripOf(listing)?.minutes ?? Infinity) <= minutes) : matching
    const value = (listing: Listing) => {
      switch (sort === 'trip' && !anchor ? 'rent' : sort) {
        case 'trip': return tripOf(listing)?.minutes ?? Infinity
        case 'size': return -(listing.areaM2 ?? -Infinity)
        case 'rail': return access.get(listing.id)?.railKm ?? Infinity
        case 'food': return -(access.get(listing.id)?.food ?? 0)
        default: return listing.price
      }
    }
    return [...shown].sort((a, b) => value(a) - value(b) || a.price - b.price)
  }, [matching, anchor, tripOf, minutes, sort, access])

  const savedIds = useMemo(() => new Set(Object.keys(saved)), [saved])
  const savedList = useMemo(() => Object.values(saved).sort((a, b) => b.savedAt - a.savedAt), [saved])
  const savedListings = useMemo(() => savedList.map((entry) => entry.listing), [savedList])
  const lineFilterLine = lineFilter == null ? null : transit?.features[lineFilter]?.properties ?? null
  const lineCounts = useMemo(() => {
    const counts: Record<TransitMode, number | null> = { train: 0, metro: 0, tram: 0, bus: 0 }
    const seen = new Set<string>()
    for (const feature of transit?.features ?? []) {
      const key = `${feature.properties.mode}:${feature.properties.code}`
      if (!seen.has(key)) { seen.add(key); counts[feature.properties.mode]!++ }
    }
    if (rail?.busLines != null) counts.bus = rail.busLines
    else if (!bus) counts.bus = null
    return counts
  }, [transit, bus, rail])

  // Unsaving also drops the home's notes and progress, so offer them back.
  const toggleSaved = useCallback((listing: Listing) => {
    const entry = saved[listing.id]
    toggle(listing)
    setNotice(entry ? { text: entry.note ? 'Removed from saved, with its notes' : 'Removed from saved', undo: () => { restore(entry); setNotice(null) } } : null)
  }, [saved, toggle, restore])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  const chooseCity = (place: Place) => {
    setChoosingCity(false)
    setRecentCities([city, ...recentCities].filter((item, index, all) => item.name !== place.name && all.findIndex(({ name }) => name === item.name) === index).slice(0, 4))
    setCity({ ...place, city: place.city || place.name })
    setSelectedId(null)
    setLineFilter(null)
    setPicking(null)
    setAnchors(anchors.filter((item) => distanceKm(item.coordinates, place.coordinates) <= 60))
  }

  // index === anchors.length adds a place.
  const setAnchorAt = (index: number, place: Place) => {
    // The first place is what makes the travel settings mean something, so show them then.
    if (!anchors.length) setTripOpen(true)
    setAnchors((current) => {
      const next = [...current]
      next[Math.min(index, current.length)] = place
      return next
    })
  }
  const removeAnchor = (index: number) => setAnchors((current) => current.filter((_, at) => at !== index))
  const nameAnchor = (index: number, at: Coordinates) => {
    const id = `pin:${at.join(',')}`
    setAnchorAt(index, { id, name: 'Pinned place', detail: '', coordinates: at })
    // The pin keeps its id until named, so a place moved or removed meanwhile is left alone.
    placeAt(at, new AbortController().signal).then((place) => {
      if (place) setAnchors((current) => current.map((item) => item.id === id ? { ...place, id } : item))
    }).catch(() => {})
  }

  const selectListing = useCallback((id: string) => {
    if (!selectedId) listScroll.current = scroller.current?.scrollTop ?? 0
    setSelectedId(id)
    setPicking(null)
    if (isMobile) setSheet('half')
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: 0 }))
  }, [selectedId, isMobile])

  const closeDetail = () => {
    setSelectedId(null)
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: listScroll.current }))
  }

  useEffect(() => {
    if (picking === null) return
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') setPicking(null) }
    window.addEventListener('keydown', cancel)
    return () => window.removeEventListener('keydown', cancel)
  }, [picking])

  const toggleIn = <T,>(list: T[], item: T) => list.includes(item) ? list.filter((value) => value !== item) : [...list, item]
  const sheetHeights = { peek: 148, half: Math.round(window.innerHeight * .52), full: Math.round(window.innerHeight * .9) }
  const sheetHeight = sheetHeights[sheet]
  const inBedrooms = countsBedrooms(city.countryCode)
  const sizeLabel = (rooms: number) => inBedrooms ? `${rooms - 1}+` : `${rooms}+`
  const filtersActive = budget != null || minRooms > 0 || kinds.length > 0 || lineFilter != null || walkLimited
  const dropWalkLimits = () => setPlaceChoices({ supermarket: { ...placeChoices.supermarket, walk: false }, gym: { ...placeChoices.gym, walk: false } })
  const ModeIcon = modeIcons[mode]
  const newHomeCurrency = housing.listings.length ? housing.currency : ({ GB: 'GBP', CH: 'CHF', US: 'USD' } as Record<string, string>)[city.countryCode ?? ''] ?? 'EUR'

  const quickFixes: { label: string, action: () => void }[] = []
  if (anchor && minutes < 60) quickFixes.push({ label: `Allow ${REACH_OPTIONS[REACH_OPTIONS.indexOf(minutes) + 1]} min`, action: () => setMinutes(REACH_OPTIONS[REACH_OPTIONS.indexOf(minutes) + 1]) })
  if (budget != null) quickFixes.push({ label: budget + 500 >= BUDGET_MAX ? 'Any rent' : `Up to ${money(budget + 500, housing.currency)}`, action: () => setBudget(budget + 500 >= BUDGET_MAX ? null : budget + 500) })
  if (kinds.length || minRooms) quickFixes.push({ label: 'Any type or size', action: () => { setKinds([]); setMinRooms(0) } })
  if (lineFilter != null) quickFixes.push({ label: 'Any line', action: () => setLineFilter(null) })
  if (walkLimited) quickFixes.push({ label: 'Drop the 10-min walk limit', action: dropWalkLimits })

  const placeEditor = (index: number) => <div key={`edit:${index}`} className="anchor-edit">
    <PlaceSearch label="Work, school or another daily place" placeholder={index ? 'Another place: gym, school, a friend…' : 'Work, school, a friend…'} near={city.coordinates} autoFocus={editingAnchor === index}
      onPick={(place) => { setAnchorAt(index, place); setEditingAnchor(null) }} onCancel={() => setEditingAnchor(null)} />
    <button type="button" className={`button subtle ${picking === index ? 'on' : ''}`} onClick={() => { setPicking(picking === index ? null : index); setEditingAnchor(null) }}><Crosshair size={16} aria-hidden /> Pick on map</button>
  </div>

  const homeList = () => {
    if (housing.state === 'loading' && !housing.listings.length) return <div className="card-skeletons" aria-label="Loading homes">{[0, 1, 2].map((item) => <div key={item} className="card-skeleton" />)}</div>
    if (!housing.listings.length) return <div className="empty">
      <p><strong>{housing.state === 'error' ? 'Couldn’t load homes.' : `No homes found around ${city.name} yet.`}</strong></p>
      <p className="muted">{housing.state === 'error' ? housing.message : `Add one you’ve found, or explore lines and places${housing.sources.some((source) => source.url) ? ', or search the source directly:' : '.'}`}</p>
      <div className="empty-actions">
        <button type="button" className="button primary" onClick={() => setAdding(true)}><Plus size={15} aria-hidden /> Add a home</button>
        {housing.state === 'error' && <button type="button" className="button" onClick={() => loadHousing()}><RefreshCw size={15} aria-hidden /> Try again</button>}
        {housing.sources.filter((source) => source.url).map((source) => <a key={source.name} className="button" href={source.url} target="_blank" rel="noreferrer">{source.name} <ArrowUpRight size={15} aria-hidden /></a>)}
      </div>
    </div>
    if (!visible.length) return <div className="empty">
      <p><strong>No homes match{anchor ? ` within ${minutes} min ${modeVerbs[mode]}${anchors.length > 1 ? ' of every place' : ''}` : ''}.</strong></p>
      {quickFixes.length > 0 && <div className="empty-actions">{quickFixes.map((fix) => <button key={fix.label} type="button" className="button" onClick={fix.action}>{fix.label}</button>)}</div>}
    </div>
    const rest = visible.length - shownCount
    return <div className="cards">
      {visible.slice(0, shownCount).map((listing) => <ListingCard key={listing.id} listing={listing} trips={tripsOf(listing)} mode={mode} access={access.get(listing.id)} lineModes={lineModes}
        saved={savedIds.has(listing.id)} status={saved[listing.id]?.status} selected={listing.id === selectedId} hovered={listing.id === hoverId}
        onSelect={selectListing} onHover={setHoverId} onToggleSave={toggleSaved} />)}
      {rest > 0 && <button type="button" className="button more" onClick={() => setShownCount(shownCount + PAGE_SIZE)}>Show {Math.min(PAGE_SIZE, rest)} more <small>of {rest.toLocaleString('en')}</small></button>}
    </div>
  }

  const savedHomes = () => {
    if (!savedList.length) return <div className="empty"><p><strong>Nothing saved yet.</strong></p><p className="muted">Tap the heart on a home to keep it here, with notes and where you are with it. Saved homes stay on this device.</p></div>
    const shown = savedList.filter((entry) => savedFilter === 'all' || entry.status === savedFilter)
    return <>
      <div className="chip-row saved-filter">
        <button type="button" className={`chip ${savedFilter === 'all' ? 'on' : ''}`} onClick={() => setSavedFilter('all')}>All <small>{savedList.length}</small></button>
        {savedStatuses.map((option) => { const count = savedList.filter((entry) => entry.status === option.id).length
          return count ? <button key={option.id} type="button" className={`chip ${savedFilter === option.id ? 'on' : ''}`} onClick={() => setSavedFilter(option.id)}>{option.label} <small>{count}</small></button> : null })}
      </div>
      <div className="cards">{shown.map(({ listing, status }) => <ListingCard key={listing.id} listing={listing} trips={tripsOf(listing)} mode={mode} access={access.get(listing.id)} lineModes={lineModes}
        saved status={status} selected={listing.id === selectedId} hovered={listing.id === hoverId} onSelect={selectListing} onHover={setHoverId} onToggleSave={toggleSaved} />)}</div>
    </>
  }

  const sourceSummary = housing.sources.map((source) => {
    const text = source.status === 'unavailable' ? 'unavailable'
      : source.total && source.total > source.count ? `${source.count} of ${source.total.toLocaleString('en')}` : source.count.toLocaleString('en')
    return <a key={source.name} href={source.url} target="_blank" rel="noreferrer" title={`Open ${source.name}`}>{source.name} {text}</a>
  })

  return <div className="app" style={isMobile ? { ['--sheet' as string]: `${sheetHeight}px` } : undefined}>
    <aside className="panel" aria-label="Homes">
      {isMobile && <SheetHandle sheet={sheet} heights={sheetHeights} onChange={setSheet} />}
      <header className="panel-head">
        {choosingCity ? <>
          <PlaceSearch label="Search for a city" placeholder="Another city…" cities countries={coverage} recent={recentCities} autoFocus onPick={chooseCity} onCancel={() => setChoosingCity(false)} />
          <button type="button" className="icon-button" aria-label="Close search" onClick={() => setChoosingCity(false)}><X size={16} aria-hidden /></button>
        </> : <>
          <span className="wordmark">houser</span>
          <button type="button" className="button subtle" aria-label={`${city.name}, change city`} onClick={() => setChoosingCity(true)}>{city.name} <ChevronDown size={16} aria-hidden /></button>
          <button type="button" className={`button ${selected || adding ? '' : 'primary'}`} onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add a home</button>
        </>}
      </header>

      <div className="panel-scroll" ref={scroller}>
        {adding ? <AddHome key={imported ? 'imported' : 'blank'} city={city} currency={newHomeCurrency} imported={imported} onBack={() => { setAdding(false); setImported(null) }}
          onAdded={(listing) => { setAdding(false); setImported(null); setTab('homes'); loadHousing(); setSelectedId(listing.id)
            setNotice({ text: 'Added to your map', undo: () => { setNotice(null); removeHome(listing.id).then(() => { closeDetail(); loadHousing() }) } }) }} />
          : selected ? <ListingDetail busShown={needBus} listing={selected} altRoute={altRoute} mode={mode} accessIndex={accessIndex}
          trips={tripsOf(selected).map(({ trip }, index) => ({ place: anchors[index], trip, route: routes[placeKey(anchors[index])] ?? null, journeys: journeys[placeKey(anchors[index])] ?? null }))} choices={placeChoices}
          saved={saved[selected.id]} onBack={closeDetail} onRemove={selected.id.startsWith('mine:') ? () => removeHome(selected.id).then(() => { closeDetail(); loadHousing() }) : undefined} onToggleSave={toggleSaved} onUpdateSaved={updateSaved} />
          : <>
            {anchor && !tripOpen ? <button type="button" className="trip-summary" onClick={() => setTripOpen(true)}>
              <ModeIcon size={20} aria-hidden />
              <span className="anchor-text"><strong>To {anchors.map((place) => place.name).join(' and ')}</strong><small>Up to {minutes} min {modeVerbs[mode]}{tripsLoading ? ' · routing…' : ''}</small></span>
              <span className="change">Change</span>
            </button> : <section className="trip" aria-labelledby="trip-title">
              <div className="trip-head"><h2 id="trip-title" className="section-title">Where do you go every day?</h2>
                {anchor && <button type="button" className="button subtle" onClick={() => { setTripOpen(false); setEditingAnchor(null) }}>Done</button>}</div>
              <div className="anchor-list">
                {anchors.map((place, index) => editingAnchor === index ? placeEditor(index) : <div key={place.id} className="anchor-row">
                  <MapPin size={18} aria-hidden />
                  <span className="anchor-text"><strong>{place.name}</strong>{place.detail && <small>{place.detail}</small>}</span>
                  <button type="button" className="icon-button" aria-label={`Change ${place.name}`} onClick={() => setEditingAnchor(index)}><Pencil size={16} aria-hidden /></button>
                  <button type="button" className="icon-button" aria-label={`Remove ${place.name}`} onClick={() => removeAnchor(index)}><X size={16} aria-hidden /></button>
                </div>)}
                {!anchors.length || editingAnchor === anchors.length || picking === anchors.length ? placeEditor(anchors.length)
                  : anchors.length < MAX_PLACES && editingAnchor === null && <button type="button" className="button subtle add-place" onClick={() => setEditingAnchor(anchors.length)}><Plus size={15} aria-hidden /> Add another place</button>}
              </div>
              {anchor && <><div className="segmented" role="radiogroup" aria-label="How you travel">
                {travelModes.map((item) => { const Icon = modeIcons[item]
                  return <button key={item} type="button" role="radio" aria-checked={mode === item} className={mode === item ? 'on' : ''} onClick={() => setMode(item)}><Icon size={17} aria-hidden />{modeLabels[item]}</button> })}
              </div>
              <div className="segmented minutes" role="radiogroup" aria-label="Longest trip">
                {REACH_OPTIONS.map((option, index) => <button key={option} type="button" role="radio" aria-checked={minutes === option} className={minutes === option ? 'on' : ''} onClick={() => setMinutes(option)}>
                  {option} min{housing.listings.length > 0 && <small>{reachCounts[index]} {reachCounts[index] === 1 ? 'home' : 'homes'}</small>}
                </button>)}
              </div>
              <p className="hint">
                {mode === 'transit' ? <><Info size={14} aria-hidden /> Transit times are rough estimates from distance.</>
                  : <><span className="reach-swatch" aria-hidden /> {anchors.length > 1 ? `Clear areas are within ${minutes} min of every place` : `Faded areas are more than ${minutes} min away`}{tripsLoading ? ' · routing…' : ''}</>}
              </p></>}
            </section>}

            <div className="filters">
              <Popover label={budget == null ? 'Any rent' : `Up to ${money(budget, housing.currency)}`} active={budget != null}>
                <label className="range"><span>Monthly rent up to <strong>{budget == null ? 'any' : money(budget, housing.currency)}</strong></span>
                  <input type="range" min={BUDGET_MIN} max={BUDGET_MAX} step={BUDGET_STEP} value={budget ?? BUDGET_MAX} onChange={(event) => setBudget(Number(event.target.value) >= BUDGET_MAX ? null : Number(event.target.value))} />
                </label>
              </Popover>
              <Popover label={minRooms ? `${sizeLabel(minRooms)} ${inBedrooms ? 'bed' : 'rooms'}` : inBedrooms ? 'Bedrooms' : 'Rooms'} active={minRooms > 0}>
                <div className="chip-row">{[0, 2, 3, 4].map((count) => <button key={count} type="button" className={`chip ${minRooms === count ? 'on' : ''}`} onClick={() => setMinRooms(count)}>{count ? sizeLabel(count) : 'Any'}</button>)}</div>
                {!inBedrooms && <p className="popover-note">Swiss counts include the living room: 3½ rooms usually means two bedrooms.</p>}
              </Popover>
              <Popover label={kinds.length ? kinds.map((kind) => kindLabels[kind]).join(', ') : 'Any type'} active={kinds.length > 0}>
                <div className="check-list">{listingKinds.map((kind) => <label key={kind}><input type="checkbox" checked={kinds.includes(kind)} onChange={() => setKinds(toggleIn(kinds, kind))} />{kindLabels[kind]}</label>)}</div>
              </Popover>
              {lineFilterLine && <button type="button" className="pill on" onClick={() => setLineFilter(null)} aria-label="Stop filtering by line">Near <LineBadge line={lineFilterLine} /><X size={14} aria-hidden /></button>}
              {walkLimits.map((kind) => {
                const Icon = placeIcons[kind]
                return <button key={kind} type="button" className="pill on" aria-label="Drop this walking limit" onClick={() => setPlaceChoices({ ...placeChoices, [kind]: { ...placeChoices[kind], walk: false } })}>
                  <Icon size={15} aria-hidden />10 min to a {kind}<X size={14} aria-hidden />
                </button>
              })}
              {filtersActive && <button type="button" className="link-button" onClick={() => { setBudget(null); setMinRooms(0); setKinds([]); setLineFilter(null); dropWalkLimits() }}>Clear</button>}
            </div>

            <div className="list-head">
              <div className="tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === 'homes'} onClick={() => setTab('homes')}>Homes <small>{housing.state === 'loading' && !housing.listings.length ? '…' : visible.length}</small></button>
                <button type="button" role="tab" aria-selected={tab === 'saved'} onClick={() => setTab('saved')}>Saved <small>{savedList.length}</small></button>
              </div>
              {tab === 'homes' && housing.listings.length > 0 && <label className="sort"><span className="visually-hidden">Sort homes</span>
                <select value={sort} onChange={(event) => setSort(event.target.value as Sort)}>{sorts.map((item) => <option key={item.id} value={item.id} disabled={item.id === 'trip' && !anchor}>{item.label}</option>)}</select>
              </label>}
            </div>
            {tab === 'homes' ? homeList() : savedHomes()}
          </>}
      </div>

      {notice && <p className="notice" role="status"><Check size={16} aria-hidden />{notice.text}<button type="button" className="link-button" onClick={notice.undo}>Undo</button></p>}
      <footer className="panel-foot">
        <span className="sources">
          {housing.state === 'loading' ? `Looking for homes around ${city.name}…` : <>{sourceSummary.length ? sourceSummary : 'No housing sources'}{housing.updatedAt ? <span className="muted"> · stored {timeAgo(housing.updatedAt)}</span> : null}</>}
        </span>
        {alertSearches.length > 0 && <Popover label={<><Bell size={15} aria-hidden /> Alerts</>}>
          <div className="about">
            <p>Get new homes for this search by email: open it on the site, check it, and press Create Alert. Forward the alert emails to houser’s mailbox and the homes arrive here.</p>
            <div className="chip-row">{alertSearches.map((search) => <a key={search.name} className="button" href={search.url} target="_blank" rel="noreferrer">{search.name} <ArrowUpRight size={15} aria-hidden /></a>)}</div>
          </div>
        </Popover>}
        <Popover label={<><Info size={15} aria-hidden /><span className="visually-hidden">About the data</span></>}>
          <div className="about">
            <p>Homes are a stored copy of the source listed here, taken at the time shown, so some may be gone. Prices, availability and exact location are the advertiser’s to confirm.</p>
            <p><ModeIcon size={14} aria-hidden /> Walk, bike and car times and the highlighted area are routed on OpenStreetMap roads with Valhalla (FOSSGIS). Transit times are distance estimates.</p>
            <p>Lines, stops, places and parks: OpenStreetMap contributors. Map: OpenFreeMap. Open data has no price levels for chains, so none are shown.</p>
          </div>
        </Popover>
      </footer>
    </aside>

    <main className="map-wrap">
      <Suspense fallback={<div className="map" />}>
        <MapView theme={dark ? 'dark' : 'light'} city={city} listings={tab === 'saved' ? savedListings : visible} savedIds={savedIds}
          selected={selected} hoverId={hoverId} anchors={anchors} reach={anchors.flatMap((place) => reach[placeKey(place)] ?? [])} minutes={minutes}
          routes={anchors.flatMap((place) => routes[placeKey(place)] ?? [])} altRoute={altRoute} transit={transit} dailyPlaces={dailyPlaces}
          parks={parks} lineModes={lineModes} places={places} lineFilter={lineFilter} picking={picking !== null} bottomInset={isMobile ? sheetHeight : 0}
          onSelect={selectListing} onHover={setHoverId} onPick={(at) => { if (picking !== null) nameAnchor(picking, at); setPicking(null) }} onAnchorMove={nameAnchor}
          onLineFilter={(index) => { setLineFilter(index); setTab('homes'); setSelectedId(null) }} />
      </Suspense>
      <LayerLegend lineModes={lineModes} places={places} lineCounts={lineCounts} transitState={transitState}
        chains={accessIndex?.chains ?? { supermarket: [], gym: [] }} chainColor={(kind, chain) => accessIndex ? chainColor(accessIndex, kind, chain) : '#888'} choices={placeChoices}
        onToggleMode={(item) => setLineModes(toggleIn(lineModes, item))} onTogglePlace={(item) => setPlaces(toggleIn(places, item))}
        onChoose={(kind, choice) => setPlaceChoices({ ...placeChoices, [kind]: choice })} />
      {picking !== null && <div className="pick-banner" role="status"><Crosshair size={16} aria-hidden /> Click the map where you go every day <button type="button" className="link-button" onClick={() => setPicking(null)}>Cancel</button></div>}
    </main>
  </div>
}
