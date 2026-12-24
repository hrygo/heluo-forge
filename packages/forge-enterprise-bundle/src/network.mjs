// IAM loads before the base. Both consume the installer's record through the same reader.
export { NETWORK_ZONE_IDS, NETWORK_ZONE_RECORD_FILE, parseNetworkZoneRecord, readNetworkZone } from '@heluo/forge-core-iam/enterprise-config';
