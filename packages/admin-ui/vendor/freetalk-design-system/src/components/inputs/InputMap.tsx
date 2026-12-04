// TODO: Migrate to Google Maps API when API key is available
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { MapContainer, Marker, TileLayer, useMap } from "react-leaflet";
import { Input } from "../primitives/Input";
import styles from "./InputMap.module.css";

export interface InputMapProps {
  lat?: number;
  lng?: number;
  zoom?: number;
}

const markerIcon = L.icon({
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

function ChangeView({ center, zoom }: { center: [number, number]; zoom: number }) {
  const map = useMap();
  map.setView(center, zoom);
  return null;
}

export function InputMap({
  lat = 40.7128,
  lng = -74.006,
  zoom = 13,
}: InputMapProps) {
  const center: [number, number] = [lat, lng];

  return (
    <div className={styles.wrapper}>
      <div className={styles.mapArea}>
        <MapContainer
          center={center}
          zoom={zoom}
          style={{ width: "100%", height: "100%" }}
          scrollWheelZoom={false}
        >
          <ChangeView center={center} zoom={zoom} />
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <Marker position={center} icon={markerIcon} />
        </MapContainer>
      </div>
      <div className={styles.coords}>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Lat</span>
          <Input defaultValue={String(lat)} />
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Lng</span>
          <Input defaultValue={String(lng)} />
        </div>
      </div>
    </div>
  );
}
