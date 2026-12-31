import type { Pet } from '@shared/settings'
import type { PetWear } from './days'

// Addresses, so that a sheet loads only when a pet wears it. Without `no-inline` Vite would put the
// ones under 4 KB, about half of them, into the script.
const files = import.meta.glob<string>('../../../assets/pets/*.png', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
})
const urls = new Map(
  Object.entries(files).map(([path, url]) => [
    path.slice(path.lastIndexOf('/') + 1, -'.png'.length),
    url,
  ]),
)

/** The sheet of a pet, dressed up for a holiday or as it is. */
export const petSheet = (pet: Exclude<Pet, 'yu'>, wear?: PetWear): string =>
  urls.get(wear ? `${pet}-${wear}` : pet)!
