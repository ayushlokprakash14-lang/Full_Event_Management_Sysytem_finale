export type UserRole = 'participant' | 'organiser';

export type EventStatus = 'draft' | 'published' | 'completed' | 'cancelled';
export type EventMode = 'offline' | 'online' | 'hybrid';

export type RegistrationStatus = 'confirmed' | 'waitlisted' | 'cancelled';

export type AnnouncementPriority = 'info' | 'update' | 'urgent';

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  organization: string | null;
  bio?: string;
  interests?: string[];
  avatarUrl?: string | null;
  isDemo?: boolean;
  emailConfirmed?: boolean;
  createdAt: string;
}

export interface ScheduleItem {
  id?: string;
  title: string;
  description: string;
  startTime: string;
  endTime: string;
  location?: string;
  sortOrder?: number;
}

export interface HealthScoreBreakdown {
  score: number;
  category: 'Excellent' | 'Strong' | 'Developing' | 'Needs Attention';
  mode: 'upcoming' | 'live_or_completed';
  metrics: {
    label: string;
    value: number;
    weight: number;
    detail: string;
  }[];
}

export interface EventItem {
  id: string;
  organiserId: string;
  organiserName: string;
  organiserOrganization: string | null;
  title: string;
  description: string;
  imageUrl: string | null;
  venue: string;
  eventDate: string;
  endDate?: string | null;
  registrationDeadline: string;
  capacity: number;
  category: string;
  eventMode?: EventMode;
  entryFee?: number;
  currency?: string;
  tags?: string[];
  isDemo?: boolean;
  status: EventStatus;
  confirmedCount: number;
  waitlistCount: number;
  checkedInCount: number;
  availableSeats: number;
  createdAt: string;
  updatedAt: string;
  schedule?: ScheduleItem[];
  myRegistration?: RegistrationItem | null;
  healthScore?: HealthScoreBreakdown;
}

export interface RegistrationItem {
  id: string;
  eventId: string;
  participantId: string;
  participantName?: string;
  participantEmail?: string;
  registrationCode: string;
  qrToken: string | null;
  status: RegistrationStatus;
  waitlistPosition: number | null;
  checkedIn: boolean;
  checkedInAt: string | null;
  registeredAt: string;
  event?: {
    id: string;
    title: string;
    venue: string;
    eventDate: string;
    registrationDeadline: string;
    category: string;
    status: EventStatus;
    imageUrl: string | null;
    organiserName: string;
    organiserOrganization: string | null;
    capacity: number;
    confirmedCount: number;
  };
  certificateCode?: string | null;
}

export interface AnnouncementItem {
  id: string;
  eventId: string;
  eventTitle: string;
  organiserId: string;
  organiserName: string;
  title: string;
  message: string;
  priority: AnnouncementPriority;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  userId: string;
  eventId: string | null;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export type CertificateTemplate = 'classic' | 'modern' | 'minimal';
export type CertificateStatus = 'active' | 'revoked';

export interface CertificateItem {
  id: string;
  registrationId: string;
  eventId: string;
  eventTitle: string;
  eventDate: string;
  venue: string;
  participantName: string;
  organiserName: string;
  organiserOrganization: string | null;
  certificateCode: string;
  template: CertificateTemplate;
  status: CertificateStatus;
  issuedAt: string;
  revokedAt?: string | null;
  revokedReason?: string | null;
}

export interface CheckInResult {
  success: boolean;
  code: 'CHECKED_IN' | 'ALREADY_CHECKED_IN' | 'WRONG_EVENT' | 'NOT_CONFIRMED' | 'NOT_FOUND';
  message: string;
  registration?: {
    id: string;
    registrationCode: string;
    participantName: string;
    participantEmail: string;
    status: RegistrationStatus;
    checkedIn: boolean;
    checkedInAt: string | null;
    eventTitle: string;
  };
}

export interface PlatformAnalytics {
  totals: {
    totalEvents: number;
    publishedEvents: number;
    draftEvents: number;
    completedEvents: number;
    totalRegistrations: number;
    confirmedRegistrations: number;
    waitlistedRegistrations: number;
    totalCapacity: number;
    availableSeats: number;
    checkedInParticipants: number;
    attendancePercentage: number;
  };
  registrationTrends: {
    date: string;
    confirmed: number;
    waitlisted: number;
    total: number;
  }[];
  eventComparison: {
    eventId: string;
    title: string;
    status: EventStatus;
    capacity: number;
    confirmed: number;
    waitlisted: number;
    checkedIn: number;
    attendanceRate: number;
    healthScore: HealthScoreBreakdown;
  }[];
}

export interface EventAnalytics {
  event: EventItem;
  totals: {
    capacity: number;
    confirmed: number;
    waitlisted: number;
    cancelled: number;
    availableSeats: number;
    checkedIn: number;
    attendancePercentage: number;
  };
  registrationTrends: {
    date: string;
    confirmed: number;
    waitlisted: number;
  }[];
  checkInTimeline: {
    hour: string;
    count: number;
  }[];
  healthScore: HealthScoreBreakdown;
}

// ============================================================================
// Expansion Module Types
// ============================================================================

export interface NoShowPredictionFactor {
  label: string;
  impact: 'positive' | 'neutral' | 'risk';
  value: string;
  explanation: string;
}

export interface NoShowPrediction {
  eventId: string;
  eventTitle: string;
  confirmedRegistrations: number;
  checkedInCount: number;
  estimatedAttendanceRate: number;
  estimatedNoShowRate: number;
  predictedAttendees: number;
  predictedNoShows: number;
  confidence: 'Low' | 'Medium' | 'High';
  dataMode: 'historical_hybrid' | 'rule_based';
  historicalEventsUsed: number;
  factors: NoShowPredictionFactor[];
  disclaimer: string;
}

export type NetworkingVisibility = 'event_attendees' | 'all_participants' | 'hidden';

export interface NetworkingProfile {
  userId: string;
  fullName: string;
  optedIn: boolean;
  visibility: NetworkingVisibility;
  headline: string;
  bio: string;
  interests: string[];
  company: string;
  roleTitle: string;
  updatedAt: string;
}

export interface NetworkingPeer {
  userId: string;
  fullName: string;
  headline: string;
  bio: string;
  interests: string[];
  company: string;
  roleTitle: string;
  isDemo?: boolean;
  sharedEvents: { id: string; title: string }[];
  connectionStatus: 'none' | 'pending_sent' | 'pending_received' | 'accepted' | 'declined';
  connectionId?: string;
}

export interface NetworkingConnection {
  id: string;
  requesterId: string;
  recipientId: string;
  otherUserId: string;
  otherUserName: string;
  otherUserHeadline: string;
  eventId: string | null;
  eventTitle: string | null;
  message: string;
  status: 'pending' | 'accepted' | 'declined';
  direction: 'sent' | 'received';
  createdAt: string;
}

export interface EventFeedbackItem {
  id: string;
  eventId: string;
  eventTitle?: string;
  participantId: string;
  participantName?: string;
  rating: number;
  contentRating: number;
  organisationRating: number;
  comment: string;
  wouldRecommend: boolean;
  createdAt: string;
}

export interface ImpactReport {
  event: {
    id: string;
    title: string;
    venue: string;
    eventDate: string;
    category: string;
    status: EventStatus;
    capacity: number;
    organiserName: string;
    organiserOrganization: string | null;
  };
  attendance: {
    confirmed: number;
    waitlisted: number;
    checkedIn: number;
    attendanceRate: number;
    capacityUtilization: number;
  };
  engagement: {
    sessionBookmarks: number;
    announcementsPublished: number;
    certificatesIssued: number;
    feedbackResponses: number;
    feedbackResponseRate: number;
  };
  satisfaction: {
    averageRating: number;
    averageContentRating: number;
    averageOrganisationRating: number;
    recommendationRate: number;
    ratingDistribution: { stars: number; count: number }[];
  };
  feedbackList: EventFeedbackItem[];
  generatedAt: string;
}

export interface AgendaBookmark {
  id: string;
  scheduleId: string;
  eventId: string;
  eventTitle: string;
  eventDate: string;
  eventVenue: string;
  sessionTitle: string;
  sessionDescription: string;
  startTime: string;
  endTime: string;
  location: string;
  reminderMinutes: number;
  hasConflict: boolean;
  conflictingSessionTitles: string[];
  createdAt: string;
}

export type LostFoundType = 'lost' | 'found';
export type LostFoundStatus = 'pending' | 'approved' | 'matched' | 'returned' | 'rejected';

export interface LostFoundItem {
  id: string;
  eventId: string;
  eventTitle: string;
  reporterId: string;
  reporterName: string;
  reportType: LostFoundType;
  itemName: string;
  description: string;
  locationHint: string;
  photoUrl: string | null;
  contactNote?: string;
  status: LostFoundStatus;
  moderationNote: string;
  createdAt: string;
  updatedAt: string;
}

export interface EventExpense {
  id: string;
  eventId: string;
  category: string;
  description: string;
  amount: number;
  expenseDate: string;
  vendor: string;
  createdAt: string;
}

export interface EventBudgetSummary {
  eventId: string;
  eventTitle: string;
  plannedBudget: number;
  currency: string;
  notes: string;
  actualExpenses: number;
  remainingBalance: number;
  utilizationPercent: number;
  categoryBreakdown: { category: string; amount: number; sharePercent: number }[];
  expenses: EventExpense[];
}

export interface OrganiserCertificateRecord {
  registrationId: string;
  participantId: string;
  participantName: string;
  participantEmail: string;
  registrationCode: string;
  checkedIn: boolean;
  checkedInAt: string | null;
  certificate: {
    id: string;
    certificateCode: string;
    template: CertificateTemplate;
    status: CertificateStatus;
    issuedAt: string;
    revokedAt: string | null;
    revokedReason: string | null;
  } | null;
}

export interface CertificateVerificationResult {
  found: boolean;
  valid: boolean;
  status: 'active' | 'revoked' | 'not_found';
  certificate?: {
    certificateCode: string;
    template: CertificateTemplate;
    participantName: string;
    eventTitle: string;
    eventDate: string;
    venue: string;
    organiserName: string;
    organiserOrganization: string | null;
    issuedAt: string;
    revokedAt: string | null;
    revokedReason: string | null;
  };
}

