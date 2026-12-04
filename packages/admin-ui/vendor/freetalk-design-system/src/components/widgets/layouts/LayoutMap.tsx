import { MapContainer, TileLayer, Marker, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import styles from "./LayoutMap.module.css";

const markerIcon = L.icon({
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

export interface MapLocation {
  id: string;
  name: string;
  address?: string;
  lat: number;
  lng: number;
  color?: string;
}

export interface LayoutMapProps {
  locations: MapLocation[];
  activeId?: string;
  onSelect?: (location: MapLocation) => void;
}

function FlyTo({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  map.flyTo([lat, lng], map.getZoom(), { duration: 0.5 });
  return null;
}

export function LayoutMap({ locations, activeId, onSelect }: LayoutMapProps) {
  const active = locations.find((l) => l.id === activeId);
  const center: [number, number] = active
    ? [active.lat, active.lng]
    : locations.length > 0
      ? [locations[0].lat, locations[0].lng]
      : [40.7128, -74.006];

  return (
    <div className={styles.root}>
      <div className={styles.sidebar}>
        <h4 className={styles.sidebarTitle}>Locations</h4>
        {locations.map((loc) => (
          <div
            key={loc.id}
            className={`${styles.locationItem} ${loc.id === activeId ? styles.locationItemActive : ""}`}
            onClick={() => onSelect?.(loc)}
          >
            <svg className={styles.locationPin} width={14} height={14} viewBox="0 0 24 24" fill={loc.color ?? "var(--semantic-primary)"}>
              <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z" />
            </svg>
            <div className={styles.locationInfo}>
              <p className={styles.locationName}>{loc.name}</p>
              {loc.address && <p className={styles.locationAddress}>{loc.address}</p>}
            </div>
          </div>
        ))}
      </div>
      <div className={styles.mapArea}>
        <MapContainer
          center={center}
          zoom={12}
          style={{ width: "100%", height: "100%" }}
          zoomControl={false}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {active && <FlyTo lat={active.lat} lng={active.lng} />}
          {locations.map((loc) => (
            <Marker
              key={loc.id}
              position={[loc.lat, loc.lng]}
              icon={markerIcon}
              eventHandlers={{ click: () => onSelect?.(loc) }}
            >
              <Popup>
                <strong>{loc.name}</strong>
                {loc.address && <br />}
                {loc.address}
              </Popup>
            </Marker>
          ))}
        </MapContainer>
      </div>
    </div>
  );
}
