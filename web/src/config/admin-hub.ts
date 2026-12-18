export const venues = [
  { id: 1, name: "21GAM" },
  { id: 11, name: "MID9" },
  { id: 12, name: "Blank" },
]

export function hubVenue(host: string, path: string) {
  const local = import.meta.env.DEV && import.meta.env.VITE_ADMIN_HUB === "true" && host === "127.0.0.1"
  if (!local && host !== "admin.gam21ofhanoi.com") return undefined
  const slug = path.split("/")[2]
  return venues.find((venue) => String(venue.id) === slug && path.startsWith("/v/"))
}

export const hub =
  typeof window === "undefined" ? undefined : hubVenue(window.location?.hostname ?? "", window.location?.pathname ?? "")
export const viewerSource = hub && import.meta.env.DEV ? import.meta.env.VITE_ADMIN_VIEWER : undefined
export const hubBase = hub ? "/v/" + hub.id : ""
