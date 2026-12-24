/**
 * Return only own property values of an object. Avoid treating prototype-inherited properties
 * such as `toString` as names declared in templates or schemas.
 */
export const ownValue = <T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined => (record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined);
