// How the tests of teams write IDs and bytes.

export const bytesOf = (base64) => new Uint8Array(Buffer.from(base64 ?? '', 'base64'));
export const base64Of = (bytes) => Buffer.from(bytes).toString('base64');

/** An ID the way a record has it, from the way the server writes it. */
export const idBytes = (id) => new Uint8Array(Buffer.from(id.replaceAll('-', ''), 'hex'));
export const hexOf = (id) => id.replaceAll('-', '');
export const idText = (bytes) => {
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
