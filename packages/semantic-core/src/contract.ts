/** Fixed contract version shared by asset and field documents. */
export const MODEL_SCHEMA_VERSION = "4.1";

/**
 * Exact previous asset/field contract versions that may appear in settled
 * historical change snapshots. This is an allowlist, not "any older version".
 */
export const HISTORICAL_MODEL_SCHEMA_VERSIONS = ["4.0"] as const;

/** Domain cards have their own envelope contract version. */
export const DOMAIN_SCHEMA_VERSION = "1.0";
