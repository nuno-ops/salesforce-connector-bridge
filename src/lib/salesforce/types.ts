/**
 * Normalised, point-in-time copy of everything a scan reads from a Salesforce org.
 * Stored as JSON on the scan row so results can be recomputed (for example after
 * the customer edits their prices) without calling Salesforce again.
 */
export interface OrgSnapshot {
  version: 1;
  capturedAt: string;
  organization: {
    id: string;
    name: string;
    /** Salesforce `Organization.OrganizationType`, e.g. "Enterprise Edition". */
    edition: string;
    isSandbox: boolean;
    instanceUrl: string;
  };
  users: SnapshotUser[];
  /** Object permissions on Opportunity, Lead and Case only. */
  objectPermissions: SnapshotObjectPermission[];
  permissionSetAssignments: { assigneeId: string; permissionSetId: string }[];
  oauthTokens: SnapshotOauthToken[];
  userLicenses: SnapshotLicense[];
  packageLicenses: SnapshotPackageLicense[];
  permissionSetLicenses: SnapshotLicense[];
  storage: SnapshotStorage | null;
  /** `null` when the Tooling API was not readable for the connected user. */
  sandboxes: SnapshotSandbox[] | null;
  /**
   * Records each user created or edited in the last 90 days across core objects.
   * Missing on snapshots taken before this was collected; `null` when no object was readable.
   */
  writeActivity?: SnapshotWriteActivity | null;
  /** Installed managed packages and when their objects last saw a record. Missing on older snapshots; `null` when unreadable. */
  installedPackages?: SnapshotInstalledPackage[] | null;
  /** Ids of active users who are frozen (they still hold a license). Missing on older snapshots; `null` when unreadable. */
  frozenUserIds?: string[] | null;
  /**
   * Ids of active users with the Service Cloud User feature license. Missing on older snapshots;
   * `null` when unreadable (usually because the org has no Service Cloud).
   */
  serviceCloudUserIds?: string[] | null;
  /** Daily API requests from the org limits. Missing on older snapshots; `null` when unreadable. */
  apiRequests?: { max: number; remaining: number } | null;
  /** Custom objects the org built itself (no namespace). Missing on older snapshots; `null` when unreadable. */
  ownCustomObjects?: number | null;
  /**
   * The org's own Salesforce subscription from the Your Account objects (needs Manage Billing).
   * Missing on older snapshots; `null` when unreadable.
   */
  salesforceAccount?: SnapshotSalesforceAccount | null;
  /**
   * Lightning page views per user, from Salesforce's Lightning Usage data. Missing on older snapshots;
   * `null` when unreadable.
   */
  pageUsage?: SnapshotPageUsage | null;
  /** Paid users deactivated in the last 180 days, from the setup audit trail. Missing on older snapshots; `null` when unreadable. */
  deactivations?: SnapshotDeactivation[] | null;
  /** What fills data storage: counts of old and recent records. Missing on older snapshots; `null` when unreadable. */
  storageDetail?: SnapshotStorageDetail | null;
  /**
   * Who holds each AI licence (Agentforce, Einstein, Data Cloud permission set licences), active users only.
   * Missing on older snapshots; `null` when unreadable.
   */
  aiLicenseAssignments?: { assigneeId: string; licenseId: string }[] | null;
  /** Agentforce agents and bots, and whether any version is active. Missing on older snapshots; `null` when unreadable. */
  agents?: { name: string; type: string | null; active: boolean }[] | null;
  /**
   * How much the org has built: own code, automations, reports in use and sites. Sizes a custom rebuild.
   * Missing on older snapshots; `null` when nothing was readable. Parts that weren't readable are 0 or `null`.
   */
  buildInventory?: SnapshotBuildInventory | null;
  /** Sales trends, only on snapshots taken before the report dropped its sales chart. */
  metrics?: {
    leadsByMonth: { month: string; count: number }[];
    opportunitiesByMonth: { month: string; count: number; won: number; wonAmount: number }[];
  };
  /** Non-fatal problems, e.g. a query the connected user lacks permission for. */
  warnings: string[];
}

export interface SnapshotUser {
  id: string;
  name: string;
  username: string;
  email: string | null;
  userType: string;
  profileId: string | null;
  profileName: string | null;
  licenseName: string | null;
  lastLoginDate: string | null;
  createdDate: string | null;
}

export interface SnapshotObjectPermission {
  /** Permission set Id (profiles have a backing permission set too). */
  parentId: string;
  /** Set when the permission set is the one owned by a profile. */
  profileId: string | null;
  sobjectType: string;
  read: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
}

export interface SnapshotOauthToken {
  id: string;
  appName: string;
  userId: string;
  useCount: number;
  lastUsedDate: string | null;
}

export interface SnapshotLicense {
  id: string;
  name: string;
  total: number;
  used: number;
}

export interface SnapshotPackageLicense {
  id: string;
  namespace: string;
  status: string;
  allowed: number;
  used: number;
}

export interface SnapshotStorage {
  dataMaxMB: number;
  dataRemainingMB: number;
  fileMaxMB: number;
  fileRemainingMB: number;
}

export interface SnapshotStorageDetail {
  /** Tasks and Events (archived ones included) created more than `oldActivityYears` ago. Missing objects weren't readable. */
  oldActivities: Partial<Record<"Task" | "Event", number>>;
  oldActivityYears: number;
  /** `null` when EmailMessage wasn't readable. */
  emails: {
    total: number;
    /** Emails created more than `oldEmailYears` ago. */
    old: number;
    oldEmailYears: number;
  } | null;
  /** Members of campaigns that are inactive and ended more than `oldCampaignYears` ago; `null` when unreadable. */
  oldCampaignMembers: number | null;
  oldCampaignYears: number;
  /** Records created in the last `growthWindowDays` per object, with the biggest creators. Missing objects weren't readable. */
  growth: Partial<Record<StorageGrowthObject, { created: number; topCreators: { userId: string; count: number }[] }>>;
  growthWindowDays: number;
}

export type StorageGrowthObject = "Task" | "Event" | "EmailMessage" | "CampaignMember";

export interface SnapshotSandbox {
  name: string;
  licenseType: string;
  description: string | null;
  /** When the sandbox was last created or refreshed. Missing on older snapshots; `null` when unknown. */
  lastRefreshed?: string | null;
}

export interface SnapshotWriteActivity {
  /** Objects whose counts are included; objects that failed to query are left out. */
  objects: string[];
  /** User Id → records created plus records last edited by that user in the window. */
  byUser: Record<string, number>;
  /** The same counts per object (object → user Id → count). Missing on older snapshots. */
  byObject?: Record<string, Record<string, number>>;
  windowDays: number;
}

export interface SnapshotInstalledPackage {
  namespace: string | null;
  name: string;
  objects: SnapshotPackageObject[];
  /** The package has more custom objects than we checked. */
  truncated: boolean;
}

export interface SnapshotPackageObject {
  apiName: string;
  label: string;
  /** Latest CreatedDate / LastModifiedDate on any record; `null` when the object is empty. */
  lastCreated: string | null;
  lastModified: string | null;
  /** The object couldn't be queried (no access or the query timed out). */
  unreadable: boolean;
}

export interface SnapshotSalesforceAccount {
  contracts: SnapshotSalesforceContract[];
  /** Invoices from roughly the last two years, newest first. */
  invoices: SnapshotSalesforceInvoice[];
}

export interface SnapshotSalesforceContract {
  id: string;
  number: string | null;
  startDate: string | null;
  endDate: string | null;
  /** Activated, Expired, Terminated, Draft, inApproval. */
  status: string | null;
  autoRenew: boolean | null;
  /** e.g. "Monthly", "Quarterly", "Annual". */
  billingFrequency: string | null;
  currency: string | null;
}

export interface SnapshotSalesforceInvoice {
  contractId: string | null;
  date: string | null;
  total: number;
  currency: string | null;
}

export interface SnapshotPageUsage {
  windowDays: number;
  /** User Id → Lightning page views in the window, any page. */
  byUser: Record<string, number>;
  /** User Id → views of Opportunity, Lead, Campaign, Quote, Contract or Forecast pages. */
  salesByUser: Record<string, number>;
  /** User Id → views of Case pages. */
  casesByUser: Record<string, number>;
  /** Users who also used the Salesforce mobile app, whose views aren't all counted here. */
  mobileUserIds: string[];
  /**
   * User Id → distinct custom objects whose pages they opened, for users who opened no sales or Case
   * pages (the only ones a Platform licence could fit). Users missing from the map opened none.
   * `null` when unreadable; missing on scans before engine v8.
   */
  customObjectsByUser?: Record<string, number> | null;
  /** Distinct users with page views per calendar month and license, over the last year. */
  monthlyActive: { month: string; license: string; users: number }[];
}

export interface SnapshotDeactivation {
  deactivatedAt: string;
  lastLoginDate: string | null;
  licenseName: string | null;
}

export interface SnapshotBuildInventory {
  /** Own Apex classes (no namespace) and their size in characters, comments left out. */
  apexClasses: number;
  apexChars: number;
  /** Own active triggers. */
  triggers: number;
  /** Own active flows by kind. */
  screenFlows: number;
  otherFlows: number;
  /** Omni-Channel routing flows. */
  routingFlows: number;
  /** Reports someone ran in the last 90 days. */
  reportsUsed: number;
  /** Experience Cloud sites (portals). */
  sites: number;
  /** Own Visualforce pages and Lightning components, from the Tooling API; `null` when unreadable. */
  visualforcePages: number | null;
  lightningComponents: number | null;
}
