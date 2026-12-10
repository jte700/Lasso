// What a reviewer typed for a drawing's value, read as the file would state
// it: a number in the unit the value is shown in, a station ("0+125.75"), or
// words. Shared by the LandXML, IFC, DXF and STEP writers.

import { HttpError } from '../history/errors.js';

const NUMBER = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|[+-]?\.\d+)\s*(.*)$/;
const STATION = /^([+-]?)(\d+)\+(\d+(?:\.\d+)?)$/;

/** A refusal that sends the change to the file's own app. */
export const refusedIn = (app, message) => new HttpError(409, `${message} Make this change in ${app}.`);

/** The unit words a shown value ends with: "m²" from "1,850.5 m²". */
export const unitOf = (shown) => String(shown ?? '').trim().match(NUMBER)?.[2]?.trim() ?? '';

/**
 * The number typed for a value shown as `before`, as { value, text }: `text`
 * is the digits as typed, without thousands separators, ready to be written.
 * A unit may follow the number only when it is the unit `before` is shown in.
 * Throws when what was typed is not such a number.
 */
export function typedNumber(after, before, app, { station = null } = {}) {
  const typed = String(after ?? '').trim();
  const stationMatch = station ? typed.match(STATION) : null;
  if (stationMatch) {
    const value = Number(stationMatch[2]) * station + Number(stationMatch[3]);
    const sign = stationMatch[1] === '-' ? -1 : 1;
    const decimals = stationMatch[3].split('.')[1]?.length ?? 0;
    const text = String(Number((sign * value).toFixed(decimals)));
    return { value: sign * value, text };
  }
  const match = typed.match(NUMBER);
  if (!match) throw refusedIn(app, 'The suggestion isn’t a number, and this value is one.');
  const unit = match[2].trim();
  if (unit && unit !== unitOf(before)) throw refusedIn(app, `Write the new value in ${unitOf(before) || 'the unit it is shown in'}.`);
  const text = match[1].replace(/,/g, '').replace(/^\+/, '');
  return { value: Number(text), text };
}

/** Text as XML attribute or element content. */
export const xmlEscaped = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The bytes with the characters from `start` to `end` of their UTF-8 reading replaced by `text`. */
export function splicedUtf8(bytes, decoded, start, end, text, skip = 0) {
  const from = skip + Buffer.byteLength(decoded.slice(0, start));
  const to = skip + Buffer.byteLength(decoded.slice(0, end));
  return Buffer.concat([bytes.subarray(0, from), Buffer.from(text, 'utf8'), bytes.subarray(to)]);
}
