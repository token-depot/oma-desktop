import { D_STABLECOINS_PROFILE } from './d-stablecoins-request.mjs';

// Use the existing wallet profile. Older releases continue to read the same
// app journal while the new profile's requests remain available to this build.
export function withDStablecoinJournal(existing, pilot) {
  return Object.freeze({
    ...existing,
    get: id => existing.get(id) ?? pilot.get(id),
    list: () => [...existing.list(), ...pilot.list()],
    put(row) {
      const isPilot = row.request.profile === D_STABLECOINS_PROFILE;
      const other = isPilot ? existing : pilot;
      if (other.get(row.request.requestId)) throw Error('The app request ID is already in use.');
      return (isPilot ? pilot : existing).put(row);
    },
  });
}
