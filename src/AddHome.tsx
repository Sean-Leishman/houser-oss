import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Bookmark, MapPin, X } from 'lucide-react'
import { addHome, fetchBookmarklet } from './api'
import { countsBedrooms, kindLabels } from './format'
import { ADD_HOME_MAX_KM, distanceKm } from './geo'
import PlaceSearch from './PlaceSearch'
import type { ImportedHome, Listing, ListingKind, Place } from './types'

interface Props {
  city: Place
  currency: string
  // Filled in from a listing page by the Send to houser bookmarklet.
  imported?: ImportedHome | null
  onBack: () => void
  onAdded: (listing: Listing) => void
}

const kinds = Object.keys(kindLabels) as ListingKind[]

const IMPORTED_ID = 'imported'
const importedPlace = (home: ImportedHome): Place | null => {
  if (!home.coordinates) return null
  const [name, ...rest] = (home.address || home.title || 'Home from the listing').split(', ')
  return { id: IMPORTED_ID, name, detail: rest.join(', '), coordinates: home.coordinates }
}

export default function AddHome({ city, currency: cityCurrency, imported, onBack, onAdded }: Props) {
  const [place, setPlace] = useState<Place | null>(() => imported ? importedPlace(imported) : null)
  const [price, setPrice] = useState(imported?.price ? String(imported.price) : '')
  const [currency, setCurrency] = useState(imported?.currency ?? cityCurrency)
  const [kind, setKind] = useState<ListingKind | ''>(imported?.kind ?? '')
  // Typed as the country counts them; stored rooms count the living room, so a UK "2 bed" is 3 rooms.
  const inBedrooms = countsBedrooms(city.countryCode)
  const livingRoom = inBedrooms ? 1 : 0
  const [rooms, setRooms] = useState(imported?.bedrooms != null && imported.kind !== 'room' && imported.kind !== 'studio' ? String(imported.bedrooms + 1 - livingRoom) : '')
  const [link, setLink] = useState(imported?.url ?? '')
  const [title, setTitle] = useState(imported?.title ?? '')
  const bookmarklet = useRef<HTMLAnchorElement>(null)
  const [bookmarkletReady, setBookmarkletReady] = useState(false)
  useEffect(() => {
    if (imported) return
    const controller = new AbortController()
    // React refuses javascript: URLs in JSX, so the link gets its href directly.
    fetchBookmarklet(controller.signal).then(({ href }) => {
      bookmarklet.current?.setAttribute('href', href)
      setBookmarkletReady(true)
    }).catch(() => {})
    return () => controller.abort()
  }, [imported])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Homes are served for the area around the city centre, so a far pick would vanish on save.
  const far = place != null && distanceKm(place.coordinates, city.coordinates) > ADD_HOME_MAX_KM

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!place || far || !(Number(price) > 0)) return
    setBusy(true)
    setError('')
    try {
      onAdded(await addHome({
        coordinates: place.coordinates, price: Number(price), currency: currency.trim().toUpperCase(), country: place.countryCode,
        title: title.trim() || [kind ? kindLabels[kind] : 'Home', place.name].join(' on '), address: [place.name, place.detail].filter(Boolean).join(', '),
        kind: kind || undefined, rooms: rooms ? Number(rooms) + livingRoom : undefined, sourceUrl: link.trim() || undefined,
        // The listing's own map pin is exact; an address search lands on the street.
        coordinateAccuracy: place.id === IMPORTED_ID ? 'exact' : 'approximate',
        ...(imported && { bedrooms: imported.bedrooms, areaM2: imported.areaM2, furnished: imported.furnished, availableFrom: imported.availableFrom, image: imported.image }),
        ...(inBedrooms && rooms && { bedrooms: Number(rooms) }),
      }))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the home')
      setBusy(false)
    }
  }

  return <form className="detail add-home" onSubmit={submit}>
    <button type="button" className="back-button" onClick={onBack}><ArrowLeft size={16} aria-hidden /> All homes</button>
    <h2>{imported ? `Add a home from ${imported.source}` : 'Add a home'}</h2>
    {imported
      ? <p className="muted">Filled in from the listing{imported.coordinates ? ', at its map pin' : ''}. Check it, then add it.</p>
      : <p className="muted">It shows on the map with trip times, like any other home.</p>}
    {imported?.image && <img className="import-photo" src={imported.image} alt="" />}
    {!imported && <div className="bookmarklet" hidden={!bookmarkletReady}>
      <p><strong>From Rightmove, Zoopla or an agent’s site</strong></p>
      <p className="muted small">Drag this button to your bookmarks bar. On a listing, click it and the home opens here, filled in.</p>
      <a ref={bookmarklet} className="button" onClick={(event) => { event.preventDefault(); window.alert('Drag this button to your bookmarks bar, then click it on a listing page.') }}><Bookmark size={15} aria-hidden /> Send to houser</a>
    </div>}

    <div className="field"><span>Address or street</span>
      {place
        ? <div className="anchor-row"><MapPin size={18} aria-hidden /><span className="anchor-text"><strong>{place.name}</strong>{place.detail && <small>{place.detail}</small>}</span>
          <button type="button" className="icon-button" aria-label="Change address" onClick={() => setPlace(null)}><X size={16} aria-hidden /></button></div>
        : <PlaceSearch label="Address of the home" placeholder="Street, postcode or building…" near={city.coordinates} autoFocus initialQuery={imported?.address} onPick={setPlace} />}
      {far && <small className="field-error">That is more than {ADD_HOME_MAX_KM} km from {city.name}. Change the city first to add a home there.</small>}
    </div>
    <div className="field-row">
      <label className="field"><span>Rent per month</span><input type="number" min="1" step="any" inputMode="decimal" required value={price} onChange={(event) => setPrice(event.target.value)} /></label>
      <label className="field narrow"><span>Currency</span><input required pattern="[A-Za-z]{3}" maxLength={3} value={currency} onChange={(event) => setCurrency(event.target.value)} /></label>
    </div>
    <div className="field-row">
      <label className="field"><span>Type</span><select value={kind} onChange={(event) => setKind(event.target.value as ListingKind | '')}>
        <option value="">Not sure</option>{kinds.map((item) => <option key={item} value={item}>{kindLabels[item]}</option>)}</select></label>
      <label className="field narrow"><span>{inBedrooms ? 'Bedrooms' : 'Rooms'}</span><input type="number" min="0" step={inBedrooms ? 1 : 0.5} value={rooms} onChange={(event) => setRooms(event.target.value)} /></label>
    </div>
    <label className="field"><span>Link to the listing <small className="muted">optional</small></span><input type="url" pattern="https://.*" placeholder="https://…" value={link} onChange={(event) => setLink(event.target.value)} /></label>
    <label className="field"><span>Name <small className="muted">optional</small></span><input maxLength={200} placeholder={place ? `${kind ? kindLabels[kind] : 'Home'} on ${place.name}` : ''} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="detail-actions"><button type="submit" className="button primary" disabled={!place || far || busy}>{busy ? 'Saving…' : 'Add home'}</button></div>
  </form>
}
