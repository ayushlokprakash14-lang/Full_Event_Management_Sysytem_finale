import { db, generateCertificateCode, generateId, generateQrToken, runTransaction } from './db.ts';

interface DemoEventSeed {
  id: string;
  organiserId: string;
  title: string;
  description: string;
  imageUrl: string;
  venue: string;
  category: string;
  startOffsetHours: number;
  durationHours: number;
  deadlineOffsetHours: number;
  capacity: number;
  eventMode: 'offline' | 'online' | 'hybrid';
  entryFee: number;
  currency: string;
  tags: string[];
  status: 'published' | 'completed';
  confirmedParticipantIds: string[];
  waitlistedParticipantIds?: string[];
  checkedInParticipantIds?: string[];
  schedule: { title: string; description: string; startTime: string; endTime: string; location: string }[];
  announcement?: { title: string; message: string; priority: 'info' | 'update' | 'urgent' };
  budget?: {
    planned: number;
    currency: string;
    notes: string;
    expenses: { category: string; description: string; amount: number; vendor: string; daysAgo: number }[];
  };
  feedback?: {
    participantId: string;
    rating: number;
    contentRating: number;
    organisationRating: number;
    comment: string;
    wouldRecommend: boolean;
  }[];
  lostFound?: {
    reporterId: string;
    reportType: 'lost' | 'found';
    itemName: string;
    description: string;
    locationHint: string;
    contactNote: string;
    status: 'pending' | 'approved' | 'matched' | 'returned';
    moderationNote: string;
  }[];
  certificateTemplate?: 'classic' | 'modern' | 'minimal';
}

const IMG = {
  tech: '/src/assets/images/event_tech_summit_1797058810350.jpg',
  hackathon: '/src/assets/images/event_ai_hackathon_1797058811863.jpg',
  workshop: '/src/assets/images/event_design_workshop_1797058812236.jpg',
  business: '/src/assets/images/event_founder_forum_1797058812441.jpg',
  college: '/src/assets/images/event_college_fest_1797063766293.jpg',
  sports: '/src/assets/images/event_sports_stadium_1797063766809.jpg',
  music: '/src/assets/images/event_music_festival_1797063767110.jpg',
  community: '/src/assets/images/event_community_drive_1797063765791.jpg',
};

export function seedComprehensiveDemoData(): void {
  // Idempotent guard: only run full expansion seed if demo marker event is not yet present.
  // Never overwrites or modifies real user-created records.
  const marker = db.prepare('SELECT id FROM events WHERE id = ?').get('demo-evt-national-hackathon-2026');
  if (marker) return;

  const now = Date.now();
  const isoFromHours = (offsetHours: number): string => {
    const d = new Date(now + offsetHours * 60 * 60 * 1000);
    d.setUTCMinutes(0, 0, 0);
    return d.toISOString();
  };
  const dateOnlyDaysAgo = (daysAgo: number): string => {
    const d = new Date(now - daysAgo * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  };

  // 5 Organiser Demo Profiles (non-impersonable: password_hash = '!locked', is_demo = 1)
  const demoOrganisers = [
    {
      id: 'demo-org-tech-club',
      email: 'tech.club@demo.justevent.local',
      fullName: 'University Technical Club (Demo)',
      organization: 'National Institute of Engineering',
      bio: 'Student-run computing society hosting national hackathons, AI bootcamps, and systems symposiums.',
      interests: ['AI & ML', 'Hackathons', 'Cloud Security', 'Full-Stack'],
    },
    {
      id: 'demo-org-cultural-committee',
      email: 'cultural.committee@demo.justevent.local',
      fullName: 'College Cultural Committee (Demo)',
      organization: 'Central Campus Cultural Board',
      bio: 'Curators of annual college fests, live music nights, dance championships, and visual arts showcases.',
      interests: ['Music', 'Dance', 'Photography', 'Campus Culture'],
    },
    {
      id: 'demo-org-ecell',
      email: 'ecell@demo.justevent.local',
      fullName: 'Entrepreneurship Cell (Demo)',
      organization: 'Campus Venture & Startup Hub',
      bio: 'Supporting student founders through pitch days, investor mixers, and business leadership summits.',
      interests: ['Startups', 'Venture Capital', 'Product Strategy', 'Networking'],
    },
    {
      id: 'demo-org-sports-committee',
      email: 'sports.committee@demo.justevent.local',
      fullName: 'Sports Committee (Demo)',
      organization: 'Inter-University Athletics Council',
      bio: 'Organising inter-college cricket, football, city marathons, and rapid chess tournaments.',
      interests: ['Cricket', 'Football', 'Running', 'Chess'],
    },
    {
      id: 'demo-org-innovation-society',
      email: 'innovation.society@demo.justevent.local',
      fullName: 'Student Innovation Society (Demo)',
      organization: 'Civic Impact & Career Collective',
      bio: 'Bridging career readiness workshops, industry lectures, and campus social impact drives.',
      interests: ['Careers', 'Social Impact', 'Sustainability', 'Mentorship'],
    },
  ];

  // 12 Participant Demo Profiles (non-impersonable: password_hash = '!locked', is_demo = 1)
  const demoParticipants = [
    {
      id: 'demo-part-01',
      email: 'aarav.cs@demo.justevent.local',
      fullName: 'Aarav Sharma (Demo)',
      institution: 'National Institute of Engineering',
      roleTitle: 'B.Tech CS Senior',
      headline: 'CS student exploring applied AI, LLMs & distributed systems',
      bio: 'Demo participant profile: passionate about machine learning labs, competitive hackathons, and open-source developer tools.',
      interests: ['AI & ML', 'Programming', 'Hackathons', 'Systems'],
    },
    {
      id: 'demo-part-02',
      email: 'meera.design@demo.justevent.local',
      fullName: 'Meera Nair (Demo)',
      institution: 'School of Visual Design',
      roleTitle: 'Communication Design Student',
      headline: 'Design student focused on documentary photography & spatial UI',
      bio: 'Demo participant profile: documenting campus festivals, exhibiting street photography, and building accessible design systems.',
      interests: ['Photography', 'UI/UX Design', 'Art', 'Cultural Events'],
    },
    {
      id: 'demo-part-03',
      email: 'rohan.biz@demo.justevent.local',
      fullName: 'Rohan Kulkarni (Demo)',
      institution: 'Institute of Management Studies',
      roleTitle: 'MBA Candidate',
      headline: 'Business student building campus fintech & SaaS ventures',
      bio: 'Demo participant profile: active at pitch competitions, founder mixers, and early-stage venture discovery sessions.',
      interests: ['Entrepreneurship', 'Startups', 'Product Strategy', 'Networking'],
    },
    {
      id: 'demo-part-04',
      email: 'kabir.sports@demo.justevent.local',
      fullName: 'Kabir Verma (Demo)',
      institution: 'State Sports University',
      roleTitle: 'Varsity Captain & Kinesiology Major',
      headline: 'Sports enthusiast competing in cricket, football & 10K runs',
      bio: 'Demo participant profile: university cricket captain and endurance runner organizing inter-college athletic meets.',
      interests: ['Cricket', 'Football', 'Marathon', 'Fitness'],
    },
    {
      id: 'demo-part-05',
      email: 'ananya.music@demo.justevent.local',
      fullName: 'Ananya Iyer (Demo)',
      institution: 'Conservatory of Performing Arts',
      roleTitle: 'Acoustic Vocalist & Music Producer',
      headline: 'Music enthusiast performing at indie fests & cultural nights',
      bio: 'Demo participant profile: indie vocalist, college band coordinator, and regular participant at cultural showcases.',
      interests: ['Music', 'Dance', 'Cultural Events', 'Live Sound'],
    },
    {
      id: 'demo-part-06',
      email: 'priya.career@demo.justevent.local',
      fullName: 'Priya Deshmukh (Demo)',
      institution: 'National Institute of Engineering',
      roleTitle: 'Final-Year Placement Coordinator',
      headline: 'Final-year student focused on placements, resumes & product roles',
      bio: 'Demo participant profile: preparing for software and product management placements while mentoring juniors on interview prep.',
      interests: ['Careers', 'Placements', 'Resume Reviews', 'Leadership'],
    },
    {
      id: 'demo-part-07',
      email: 'dev.sec@demo.justevent.local',
      fullName: 'Dev Patel (Demo)',
      institution: 'Cyber & Cloud Academy',
      roleTitle: 'Security Research Student',
      headline: 'Cybersecurity enthusiast active in CTF challenges & AppSec',
      bio: 'Demo participant profile: focused on web application security, zero-trust architecture, and ethical hacking conferences.',
      interests: ['Cybersecurity', 'Cloud', 'Programming', 'Hackathons'],
    },
    {
      id: 'demo-part-08',
      email: 'sneha.web@demo.justevent.local',
      fullName: 'Sneha Reddy (Demo)',
      institution: 'Tech Valley University',
      roleTitle: 'Full-Stack Developer',
      headline: 'Full-stack React & TypeScript builder shipping community apps',
      bio: 'Demo participant profile: loves 24-hour coding sprints, TypeScript tooling, and mentoring first-time bootcamp builders.',
      interests: ['Web Development', 'Programming', 'Hackathons', 'Open Source'],
    },
    {
      id: 'demo-part-09',
      email: 'vikram.impact@demo.justevent.local',
      fullName: 'Vikram Joshi (Demo)',
      institution: 'Civic Leadership College',
      roleTitle: 'Community Volunteer Lead',
      headline: 'Sustainability advocate & blood-drive student volunteer',
      bio: 'Demo participant profile: leads weekend urban plantation drives, campus blood donation camps, and civic volunteering.',
      interests: ['Volunteering', 'Sustainability', 'Community', 'Healthcare'],
    },
    {
      id: 'demo-part-10',
      email: 'tara.chess@demo.justevent.local',
      fullName: 'Tara Menon (Demo)',
      institution: 'Institute of Mathematical Sciences',
      roleTitle: 'FIDE-Rated Collegiate Chess Player',
      headline: 'Competitive chess strategist & quantitative analytics student',
      bio: 'Demo participant profile: competes in inter-college rapid chess tournaments and data analytics seminars.',
      interests: ['Chess', 'Analytics', 'Careers', 'AI & ML'],
    },
    {
      id: 'demo-part-11',
      email: 'arjun.robotics@demo.justevent.local',
      fullName: 'Arjun Mehta (Demo)',
      institution: 'National Institute of Engineering',
      roleTitle: 'Mechatronics Junior',
      headline: 'Hardware & IoT student active in technical symposiums',
      bio: 'Demo participant profile: builds autonomous rovers, presents research papers at symposiums, and mentors freshers.',
      interests: ['Robotics', 'Symposiums', 'Programming', 'Innovation'],
    },
    {
      id: 'demo-part-12',
      email: 'nisha.media@demo.justevent.local',
      fullName: 'Nisha Kapoor (Demo)',
      institution: 'School of Visual Design',
      roleTitle: 'Visual Storyteller & Filmmaker',
      headline: 'Media student covering cultural fests, art labs & exhibitions',
      bio: 'Demo participant profile: curates photography galleries, short event aftermovies, and creative workshops.',
      interests: ['Photography', 'Art', 'Music', 'Storytelling'],
    },
  ];

  const P = demoParticipants.map((p) => p.id);

  // 28 Realistic Sample Events across all 7 categories (covering every requested event title)
  const demoEvents: DemoEventSeed[] = [
    // 1. TECHNOLOGY (5 events)
    {
      id: 'demo-evt-national-hackathon-2026',
      organiserId: 'demo-org-tech-club',
      title: 'National Hackathon 2026',
      description:
        'Flagship 36-hour inter-university build marathon bringing together student developers, AI engineers, and product designers to ship working prototypes across FinTech, HealthTech, and Civic AI tracks. Includes mentor office hours, cloud credits, and live jury demos.',
      imageUrl: IMG.hackathon,
      venue: 'Innovation Arena, Main Tech Park — Bengaluru',
      category: 'Technology',
      startOffsetHours: 24 * 16,
      durationHours: 36,
      deadlineOffsetHours: 24 * 12,
      capacity: 300,
      eventMode: 'offline',
      entryFee: 250,
      currency: 'INR',
      tags: ['Hackathon', 'AI', '36-Hour Sprint', 'Multi-Day'],
      status: 'published',
      confirmedParticipantIds: [P[0], P[6], P[7], P[10], P[2], P[5]],
      schedule: [
        { title: 'Team Check-In & QR Verification', description: 'Verify team passes, collect hardware kits, and pick workspace tables.', startTime: '08:30', endTime: '09:30', location: 'Arena Concourse' },
        { title: 'Opening Ceremony & Problem Statements', description: 'Track briefings from industry engineering partners.', startTime: '09:30', endTime: '11:00', location: 'Main Auditorium' },
        { title: 'Architecture Review & Mentor Rounds', description: '1-on-1 feedback sessions with staff engineers and security leads.', startTime: '16:00', endTime: '19:00', location: 'Mentor Bay A–D' },
        { title: 'Final Pitch Demos & Prize Distribution', description: 'Top 15 teams present live demos to the national jury.', startTime: '15:00', endTime: '18:30', location: 'Main Auditorium' },
      ],
      announcement: {
        title: 'API Credits & Hardware Kits Ready at Desk A',
        message: 'All confirmed teams can collect their sandbox credentials immediately after QR pass check-in at Arena Concourse.',
        priority: 'info',
      },
      budget: {
        planned: 450000,
        currency: 'INR',
        notes: 'Sponsored by campus alumni & cloud developer partners.',
        expenses: [
          { category: 'Venue', description: '36-hour Innovation Arena booking & power backup', amount: 140000, vendor: 'TechPark Venues', daysAgo: 12 },
          { category: 'Catering', description: 'Meals, midnight coffee & hydration for 300 builders', amount: 125000, vendor: 'Campus Kitchen Co.', daysAgo: 7 },
          { category: 'Audio/Visual', description: 'Main stage LED wall, livestream & wireless mics', amount: 68000, vendor: 'ProStage AV', daysAgo: 4 },
          { category: 'Swag & Materials', description: 'Builder T-shirts, lanyards & QR badges', amount: 42000, vendor: 'PrintCraft Studio', daysAgo: 2 },
        ],
      },
    },
    {
      id: 'demo-evt-ai-ml-workshop',
      organiserId: 'demo-org-tech-club',
      title: 'AI & Machine Learning Workshop',
      description:
        'Hands-on practical workshop covering transformer architectures, retrieval-augmented generation, evaluation benchmarks, and deploying lightweight inference APIs. Bring a laptop with Python 3.11+.',
      imageUrl: IMG.tech,
      venue: 'Computer Science Block, Seminar Lab 302 (Hybrid Stream)',
      category: 'Technology',
      startOffsetHours: -2, // Ongoing right now!
      durationHours: 8,
      deadlineOffsetHours: -24,
      capacity: 60,
      eventMode: 'hybrid',
      entryFee: 0,
      currency: 'INR',
      tags: ['AI & ML', 'Hands-On', 'Hybrid', 'Free'],
      status: 'published',
      confirmedParticipantIds: [P[0], P[6], P[7], P[9], P[10]],
      checkedInParticipantIds: [P[0], P[6], P[7], P[10]],
      schedule: [
        { title: 'Environment Setup & QR Check-In', description: 'Verify notebook access and GPU runtime quotas.', startTime: '09:00', endTime: '09:45', location: 'Lab 302' },
        { title: 'Lab 1: Embeddings & Semantic Retrieval', description: 'Build a vector search index and evaluate precision@k.', startTime: '10:00', endTime: '12:30', location: 'Lab 302 & Zoom' },
        { title: 'Lab 2: Structured Output & Guardrails', description: 'Schema validation, latency profiling, and production deployment.', startTime: '14:00', endTime: '16:30', location: 'Lab 302 & Zoom' },
      ],
      announcement: {
        title: 'Live Lab Notebook Repository Published',
        message: 'Session 1 is live now in Lab 302 and via the hybrid stream link. Please have your QR pass ready at entry.',
        priority: 'update',
      },
      lostFound: [
        {
          reporterId: P[0],
          reportType: 'found',
          itemName: 'Matte Black USB-C Power Bank (20,000mAh)',
          description: 'Found plugged into row 3 workstation near the projector switch after Lab 1.',
          locationHint: 'Seminar Lab 302, Row 3',
          contactNote: 'Demo Desk Note — Handed to Lab 302 coordinator.',
          status: 'approved',
          moderationNote: 'Held securely at Lab 302 check-in table for owner verification.',
        },
      ],
    },
    {
      id: 'demo-evt-fullstack-bootcamp',
      organiserId: 'demo-org-tech-club',
      title: 'Full Stack Web Development Bootcamp',
      description:
        'Intensive 2-day cohort workshop taking participants from database modeling and REST API authentication to responsive React + Tailwind production deployment. Strictly capped to ensure mentor code reviews.',
      imageUrl: IMG.workshop,
      venue: 'Online Live Cohort (Interactive Code Rooms)',
      category: 'Technology',
      startOffsetHours: 24 * 8,
      durationHours: 32,
      deadlineOffsetHours: 24 * 6,
      capacity: 6, // Fully booked with waitlist!
      eventMode: 'online',
      entryFee: 199,
      currency: 'INR',
      tags: ['React', 'TypeScript', 'Online', 'Waitlist Open'],
      status: 'published',
      confirmedParticipantIds: [P[0], P[1], P[5], P[6], P[7], P[10]],
      waitlistedParticipantIds: [P[2], P[9]],
      schedule: [
        { title: 'Day 1: PostgreSQL Schema & Auth Security', description: 'Row-level security, session hardening, and API design.', startTime: '10:00', endTime: '13:00', location: 'Online Room 1' },
        { title: 'Day 1: React State & Responsive UI', description: 'Component composition, Tailwind layouts, and accessibility.', startTime: '14:30', endTime: '17:30', location: 'Online Room 1' },
        { title: 'Day 2: Testing, CI & Live Deployment', description: 'Automated integration tests and cloud deployment walkthrough.', startTime: '10:00', endTime: '14:00', location: 'Online Room 1' },
      ],
      announcement: {
        title: 'Cohort Full — Automated FIFO Waitlist Active',
        message: 'All 6 mentored seats are reserved. Join the waiting list to be promoted automatically if a confirmed builder cancels.',
        priority: 'update',
      },
    },
    {
      id: 'demo-evt-cybersecurity-conf',
      organiserId: 'demo-org-tech-club',
      title: 'Cybersecurity Awareness Conference',
      description:
        'Completed annual security conference featuring red-team walkthroughs, OWASP API defense talks, and live incident response tabletop drills with enterprise CISOs.',
      imageUrl: IMG.tech,
      venue: 'Auditorium B, Engineering Campus',
      category: 'Technology',
      startOffsetHours: -24 * 18,
      durationHours: 8,
      deadlineOffsetHours: -24 * 20,
      capacity: 180,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Cybersecurity', 'AppSec', 'Completed', 'Free'],
      status: 'completed',
      confirmedParticipantIds: [P[0], P[6], P[7], P[9], P[10], P[5], P[2]],
      checkedInParticipantIds: [P[0], P[6], P[7], P[9], P[10], P[5]],
      certificateTemplate: 'modern',
      schedule: [
        { title: 'Keynote: Zero-Trust in Modern Web Apps', description: 'Eliminating broken access control and token leakage.', startTime: '09:30', endTime: '11:00', location: 'Auditorium B' },
        { title: 'Live Capture-the-Flag Clinic', description: 'Guided exploit analysis and patching lab.', startTime: '11:30', endTime: '14:00', location: 'Cyber Lab 1' },
        { title: 'Panel: Careers in Security Engineering', description: 'Q&A with AppSec engineers and bug bounty hunters.', startTime: '15:00', endTime: '16:30', location: 'Auditorium B' },
      ],
      budget: {
        planned: 120000,
        currency: 'INR',
        notes: 'Completed conference ledger.',
        expenses: [
          { category: 'Speakers', description: 'Guest travel & honorariums for 4 security leads', amount: 48000, vendor: 'Campus Travel Desk', daysAgo: 21 },
          { category: 'Catering', description: 'Lunch boxes & tea breaks for attendees', amount: 38500, vendor: 'FreshBite Catering', daysAgo: 18 },
          { category: 'Audio/Visual', description: 'Live capture recording & stage mics', amount: 22000, vendor: 'SonicAV', daysAgo: 18 },
        ],
      },
      feedback: [
        {
          participantId: P[6],
          rating: 5,
          contentRating: 5,
          organisationRating: 5,
          comment: 'The live CTF lab and OWASP session were directly applicable to our capstone project. QR check-in took under 5 seconds.',
          wouldRecommend: true,
        },
        {
          participantId: P[0],
          rating: 5,
          contentRating: 5,
          organisationRating: 4,
          comment: 'Great technical depth from the guest CISOs. Would love an extra hour for the incident response drill next year.',
          wouldRecommend: true,
        },
        {
          participantId: P[7],
          rating: 4,
          contentRating: 5,
          organisationRating: 4,
          comment: 'Very clear authentication and RLS best practices. Smooth digital certificate issuance right after the closing panel.',
          wouldRecommend: true,
        },
      ],
    },
    {
      id: 'demo-evt-startup-pitch-comp',
      organiserId: 'demo-org-ecell',
      title: 'Startup Pitch Competition',
      description:
        'Student and early-stage founders pitch 5-minute product demos before angel investors and accelerator partners for non-dilutive micro-grants and cloud incubation.',
      imageUrl: IMG.business,
      venue: 'Venture Auditorium & Zoom Broadcast',
      category: 'Technology',
      startOffsetHours: 24 * 22,
      durationHours: 6,
      deadlineOffsetHours: 24 * 18,
      capacity: 150,
      eventMode: 'hybrid',
      entryFee: 150,
      currency: 'INR',
      tags: ['Pitch', 'Startups', 'Hybrid', 'Grants'],
      status: 'published',
      confirmedParticipantIds: [P[2], P[0], P[5], P[7]],
      schedule: [
        { title: 'Founder Pitch Deck Check & QR Scan', description: 'Final slide upload and stage soundcheck.', startTime: '10:00', endTime: '11:00', location: 'Venture Foyer' },
        { title: 'Semi-Final Pitches (12 Teams)', description: '5-minute pitches + 3-minute jury Q&A.', startTime: '11:00', endTime: '13:30', location: 'Venture Auditorium' },
        { title: 'Grand Finale & Grant Announcements', description: 'Top 5 finalists compete for the ₹2,00,000 seed grant.', startTime: '14:30', endTime: '16:30', location: 'Venture Auditorium' },
      ],
    },

    // 2. COLLEGE AND UNIVERSITY (5 events)
    {
      id: 'demo-evt-annual-college-fest',
      organiserId: 'demo-org-cultural-committee',
      title: 'Annual College Fest',
      description:
        'Three-day flagship university festival uniting music headliners, tech exhibitions, culinary pop-ups, street art walls, and inter-department showcases across the entire campus.',
      imageUrl: IMG.college,
      venue: 'Central Campus Amphitheater & Grounds',
      category: 'College & University',
      startOffsetHours: 24 * 29,
      durationHours: 60,
      deadlineOffsetHours: 24 * 26,
      capacity: 1200,
      eventMode: 'offline',
      entryFee: 350,
      currency: 'INR',
      tags: ['Multi-Day', 'Campus Fest', 'Flagship', 'Live Stage'],
      status: 'published',
      confirmedParticipantIds: [P[0], P[1], P[2], P[3], P[4], P[5], P[8], P[11]],
      schedule: [
        { title: 'Day 1: Campus Parade & Inauguration', description: 'Opening procession and student club pavilions.', startTime: '10:00', endTime: '12:30', location: 'Main Quadrangle' },
        { title: 'Day 2: Battle of the Bands & Art Walk', description: '10 collegiate bands perform live alongside student installations.', startTime: '16:00', endTime: '20:30', location: 'Central Amphitheater' },
        { title: 'Day 3: Pro-Night Concert & Closing Fireworks', description: 'Headline live concert and annual festival awards.', startTime: '18:30', endTime: '22:00', location: 'Central Amphitheater' },
      ],
      announcement: {
        title: 'Digital QR Wristband Exchange Opens Early',
        message: 'Pre-registered students can scan their JustEvent QR pass at Gate 1 starting 09:00 on Day 1 for fast-track fest wristbands.',
        priority: 'info',
      },
      budget: {
        planned: 950000,
        currency: 'INR',
        notes: '3-day festival budget including stage production and campus security.',
        expenses: [
          { category: 'Audio/Visual', description: 'Main amphitheater sound rig & lighting truss', amount: 320000, vendor: 'Aurora Live Productions', daysAgo: 9 },
          { category: 'Security', description: '3-day gate crowd management & emergency medical unit', amount: 110000, vendor: 'SafeGuard Campus Ops', daysAgo: 6 },
          { category: 'Marketing', description: 'Inter-college outreach, posters & digital reels', amount: 65000, vendor: 'Student Media Guild', daysAgo: 5 },
          { category: 'Venue', description: 'Food court canopies & green rooms', amount: 145000, vendor: 'EventCraft Rentals', daysAgo: 3 },
        ],
      },
    },
    {
      id: 'demo-evt-freshers-welcome',
      organiserId: 'demo-org-cultural-committee',
      title: 'Freshers Welcome',
      description:
        'Warm welcome evening for incoming first-year students featuring club showcase booths, ice-breaker trivia, acoustic performances, and peer mentorship sign-ups.',
      imageUrl: IMG.college,
      venue: 'Student Union Hall & Courtyard',
      category: 'College & University',
      startOffsetHours: -24 * 32,
      durationHours: 5,
      deadlineOffsetHours: -24 * 34,
      capacity: 400,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Freshers', 'Orientation', 'Completed', 'Free'],
      status: 'completed',
      confirmedParticipantIds: [P[1], P[4], P[8], P[10], P[11]],
      checkedInParticipantIds: [P[1], P[4], P[8], P[10], P[11]],
      certificateTemplate: 'minimal',
      schedule: [
        { title: 'Welcome Desk & Club Expo', description: 'Meet 24 campus technical, sports, and arts societies.', startTime: '16:00', endTime: '17:30', location: 'Union Courtyard' },
        { title: 'Ice-Breaker Stage & Talent Showcase', description: 'Live performances and mentorship matching.', startTime: '17:30', endTime: '20:30', location: 'Student Union Hall' },
      ],
      feedback: [
        {
          participantId: P[11],
          rating: 5,
          contentRating: 5,
          organisationRating: 5,
          comment: 'Super welcoming vibe! Found both the photography club and film society on day one.',
          wouldRecommend: true,
        },
        {
          participantId: P[4],
          rating: 4,
          contentRating: 4,
          organisationRating: 5,
          comment: 'Acoustic open mic was a highlight and entry queue moved smoothly.',
          wouldRecommend: true,
        },
      ],
    },
    {
      id: 'demo-evt-cultural-night',
      organiserId: 'demo-org-cultural-committee',
      title: 'Cultural Night',
      description:
        'An evening celebrating regional dance ensembles, classical fusion, theatre skits, and spoken-word poetry performed by students from 12 departments.',
      imageUrl: IMG.music,
      venue: 'Grand Convocation Auditorium',
      category: 'College & University',
      startOffsetHours: 24 * 11,
      durationHours: 4,
      deadlineOffsetHours: 24 * 9,
      capacity: 500,
      eventMode: 'offline',
      entryFee: 100,
      currency: 'INR',
      tags: ['Culture', 'Theatre', 'Music', 'Evening'],
      status: 'published',
      confirmedParticipantIds: [P[1], P[4], P[11], P[8]],
      schedule: [
        { title: 'Doors Open & Seating', description: 'Scan your QR ticket at the West Foyer.', startTime: '17:30', endTime: '18:00', location: 'West Foyer' },
        { title: 'Classical Fusion & Folk Showcase', description: 'Choreographed performances across 8 student troupes.', startTime: '18:00', endTime: '20:00', location: 'Grand Auditorium' },
        { title: 'Theatre Finale & Curtain Call', description: 'One-act play followed by community dinner.', startTime: '20:15', endTime: '21:30', location: 'Grand Auditorium' },
      ],
    },
    {
      id: 'demo-evt-inter-college-comp',
      organiserId: 'demo-org-innovation-society',
      title: 'Inter-College Competition',
      description:
        'Multi-track inter-collegiate championship combining parliamentary debate, case-study strategy, product teardown, and quiz bowls with 18 visiting universities.',
      imageUrl: IMG.business,
      venue: 'Academic Block C — Lecture Complex',
      category: 'College & University',
      startOffsetHours: 24 * 19,
      durationHours: 9,
      deadlineOffsetHours: 24 * 16,
      capacity: 240,
      eventMode: 'offline',
      entryFee: 200,
      currency: 'INR',
      tags: ['Debate', 'Case Study', 'Inter-College', 'Trophy'],
      status: 'published',
      confirmedParticipantIds: [P[2], P[5], P[9], P[10]],
      schedule: [
        { title: 'Delegation Registration', description: 'University team check-in and room allocations.', startTime: '08:30', endTime: '09:30', location: 'Block C Atrium' },
        { title: 'Preliminary Rounds: Debate & Case Study', description: 'Parallel elimination heats across 6 halls.', startTime: '09:45', endTime: '13:00', location: 'Halls C1–C6' },
        { title: 'Grand Finals & Rolling Trophy Ceremony', description: 'Finals judging and championship awards.', startTime: '14:30', endTime: '17:30', location: 'Main Lecture Hall' },
      ],
    },
    {
      id: 'demo-evt-technical-symposium',
      organiserId: 'demo-org-tech-club',
      title: 'Technical Symposium',
      description:
        'Annual undergraduate research symposium featuring peer-reviewed student paper presentations, robotics demonstrations, and faculty poster critiques.',
      imageUrl: IMG.hackathon,
      venue: 'Engineering Research Center (Hybrid)',
      category: 'College & University',
      startOffsetHours: 24 * 24,
      durationHours: 16,
      deadlineOffsetHours: 24 * 20,
      capacity: 220,
      eventMode: 'hybrid',
      entryFee: 150,
      currency: 'INR',
      tags: ['Research', 'Robotics', 'Papers', 'Hybrid'],
      status: 'published',
      confirmedParticipantIds: [P[0], P[10], P[6], P[7]],
      schedule: [
        { title: 'Poster Gallery & Robotics Expo', description: 'Interactive hardware and AI demos by 30 student teams.', startTime: '09:30', endTime: '12:00', location: 'Research Atrium' },
        { title: 'Paper Track A: Intelligent Systems', description: 'Selected undergraduate paper presentations.', startTime: '13:00', endTime: '15:30', location: 'Seminar Hall 1' },
        { title: 'Paper Track B: Embedded & IoT', description: 'Overlapping hardware architecture research track.', startTime: '14:00', endTime: '16:00', location: 'Seminar Hall 2' },
      ],
    },

    // 3. EDUCATION AND CAREER (4 events)
    {
      id: 'demo-evt-career-guidance',
      organiserId: 'demo-org-innovation-society',
      title: 'Career Guidance Seminar',
      description:
        'Structured career roadmap seminar covering software engineering, product management, research fellowships, and MBA pathways led by alumni mentors.',
      imageUrl: IMG.business,
      venue: 'Central Library Auditorium & Livestream',
      category: 'Education & Career',
      startOffsetHours: 24 * 5,
      durationHours: 3,
      deadlineOffsetHours: 24 * 4,
      capacity: 200,
      eventMode: 'hybrid',
      entryFee: 0,
      currency: 'INR',
      tags: ['Career', 'Mentorship', 'Hybrid', 'Free'],
      status: 'published',
      confirmedParticipantIds: [P[5], P[0], P[2], P[9]],
      schedule: [
        { title: 'Alumni Career Path Panel', description: 'Comparing engineering, product, design, and analytics tracks.', startTime: '15:00', endTime: '16:30', location: 'Library Auditorium' },
        { title: 'Breakout Q&A Circles', description: 'Small-group mentorship by career domain.', startTime: '16:30', endTime: '18:00', location: 'Reading Rooms 1–4' },
      ],
    },
    {
      id: 'demo-evt-resume-workshop',
      organiserId: 'demo-org-innovation-society',
      title: 'Resume Building Workshop',
      description:
        'Hands-on ATS resume clinic and portfolio critique where hiring managers review student resumes live and share proven impact-bullet frameworks.',
      imageUrl: IMG.workshop,
      venue: 'Career Development Center, Room 104',
      category: 'Education & Career',
      startOffsetHours: 24 * 7,
      durationHours: 3,
      deadlineOffsetHours: 24 * 5,
      capacity: 4, // Fully booked with waitlist!
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Resume', 'Small Cohort', 'Waitlist Open', 'Free'],
      status: 'published',
      confirmedParticipantIds: [P[5], P[0], P[1], P[7]],
      waitlistedParticipantIds: [P[9], P[10], P[2]],
      schedule: [
        { title: 'ATS Teardown & Quantifying Impact', description: 'Common mistakes that filter out strong student candidates.', startTime: '14:00', endTime: '15:15', location: 'Room 104' },
        { title: '1-on-1 Live Resume Reviews', description: 'Individual line-by-line feedback with recruiters.', startTime: '15:30', endTime: '17:00', location: 'Room 104' },
      ],
      announcement: {
        title: 'All 4 Live-Critique Slots Reserved',
        message: 'Waitlisted participants will be automatically promoted if a slot opens before the workshop.',
        priority: 'update',
      },
    },
    {
      id: 'demo-evt-placement-prep',
      organiserId: 'demo-org-innovation-society',
      title: 'Placement Preparation Session',
      description:
        'Completed intensive placement readiness bootcamp covering DSA mock interviews, system design fundamentals, and behavioral STAR storytelling.',
      imageUrl: IMG.tech,
      venue: 'Online Interactive Classroom',
      category: 'Education & Career',
      startOffsetHours: -24 * 12,
      durationHours: 5,
      deadlineOffsetHours: -24 * 14,
      capacity: 150,
      eventMode: 'online',
      entryFee: 0,
      currency: 'INR',
      tags: ['Placements', 'Mock Interviews', 'Online', 'Completed'],
      status: 'completed',
      confirmedParticipantIds: [P[5], P[0], P[6], P[7], P[9], P[10]],
      checkedInParticipantIds: [P[5], P[0], P[6], P[7], P[9]],
      certificateTemplate: 'classic',
      schedule: [
        { title: 'Technical Coding Round Strategy', description: 'Time management and edge-case communication.', startTime: '10:00', endTime: '12:00', location: 'Online Main Room' },
        { title: 'Mock Behavioral Interviews', description: 'Peer and alumni practice sessions with rubric scoring.', startTime: '13:00', endTime: '15:00', location: 'Breakout Rooms' },
      ],
      feedback: [
        {
          participantId: P[5],
          rating: 5,
          contentRating: 5,
          organisationRating: 5,
          comment: 'The mock interview rubrics gave me exact pointers before my campus technical round.',
          wouldRecommend: true,
        },
        {
          participantId: P[9],
          rating: 5,
          contentRating: 4,
          organisationRating: 5,
          comment: 'Very structured pacing and helpful follow-up checklist.',
          wouldRecommend: true,
        },
      ],
    },
    {
      id: 'demo-evt-guest-lecture',
      organiserId: 'demo-org-innovation-society',
      title: 'Industry Expert Guest Lecture',
      description:
        'Distinguished lecture on scaling global payment infrastructure and engineering leadership by a Principal Architect from a leading cloud payments company.',
      imageUrl: IMG.business,
      venue: 'Senate Hall, Administrative Wing',
      category: 'Education & Career',
      startOffsetHours: 24 * 14,
      durationHours: 2,
      deadlineOffsetHours: 24 * 12,
      capacity: 180,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Guest Lecture', 'Architecture', 'Free'],
      status: 'published',
      confirmedParticipantIds: [P[0], P[2], P[5], P[6]],
      schedule: [
        { title: 'Guest Keynote: High-Throughput Ledger Systems', description: 'Idempotency, distributed consensus, and fault isolation.', startTime: '16:00', endTime: '17:15', location: 'Senate Hall' },
        { title: 'Open Floor Q&A & Networking Tea', description: 'Interactive discussion with the speaker.', startTime: '17:15', endTime: '18:00', location: 'Senate Foyer' },
      ],
    },

    // 4. SPORTS AND FITNESS (4 events)
    {
      id: 'demo-evt-cricket-tournament',
      organiserId: 'demo-org-sports-committee',
      title: 'Inter-College Cricket Tournament',
      description:
        '16-team T20 floodlit inter-college knockout championship hosted at the university cricket pavilion with official scorers and live fixture boards.',
      imageUrl: IMG.sports,
      venue: 'University Cricket Oval & Floodlit Ground',
      category: 'Sports & Fitness',
      startOffsetHours: 24 * 13,
      durationHours: 54,
      deadlineOffsetHours: 24 * 10,
      capacity: 320,
      eventMode: 'offline',
      entryFee: 500,
      currency: 'INR',
      tags: ['Cricket', 'T20', 'Multi-Day', 'Tournament'],
      status: 'published',
      confirmedParticipantIds: [P[3], P[0], P[2], P[8]],
      schedule: [
        { title: 'Captains Toss & Opening Match', description: 'Group A fixture under morning conditions.', startTime: '08:00', endTime: '11:30', location: 'Main Oval Pitch 1' },
        { title: 'Floodlit Semi-Finals', description: 'Knockout evening fixtures with spectator stands open.', startTime: '17:30', endTime: '21:30', location: 'Main Oval Pitch 1' },
        { title: 'Championship Final & Trophy Presentation', description: 'Title clash and Player of the Tournament awards.', startTime: '18:00', endTime: '22:00', location: 'Main Oval Pitch 1' },
      ],
      budget: {
        planned: 280000,
        currency: 'INR',
        notes: 'Pitch preparation, umpiring panel, floodlights, and trophies.',
        expenses: [
          { category: 'Venue', description: 'Pitch turf rolling & stadium floodlight power', amount: 95000, vendor: 'Campus Grounds Dept', daysAgo: 8 },
          { category: 'Operations', description: 'Certified umpires, scorers & match balls', amount: 64000, vendor: 'State Cricket Assoc.', daysAgo: 5 },
          { category: 'Catering', description: 'Team hydration, electrolytes & dug-out lunches', amount: 42000, vendor: 'FitFuel Catering', daysAgo: 3 },
        ],
      },
    },
    {
      id: 'demo-evt-football-championship',
      organiserId: 'demo-org-sports-committee',
      title: 'Football Championship',
      description:
        'Seven-a-side inter-university evening football league played on FIFA-grade artificial turf with knockout quarterfinals and live commentary.',
      imageUrl: IMG.sports,
      venue: 'North Athletics Stadium — Turf Arena',
      category: 'Sports & Fitness',
      startOffsetHours: 24 * 20,
      durationHours: 30,
      deadlineOffsetHours: 24 * 17,
      capacity: 250,
      eventMode: 'offline',
      entryFee: 400,
      currency: 'INR',
      tags: ['Football', 'Championship', 'Multi-Day'],
      status: 'published',
      confirmedParticipantIds: [P[3], P[8], P[10]],
      schedule: [
        { title: 'Squad Verification & Kit Check', description: 'QR pass check-in for all team rosters.', startTime: '15:00', endTime: '16:00', location: 'North Gate' },
        { title: 'Group Stage Matches', description: 'Back-to-back 7v7 league fixtures.', startTime: '16:15', endTime: '20:30', location: 'Turf Pitch A & B' },
        { title: 'Finals & Golden Boot Award', description: 'Championship final under floodlights.', startTime: '18:30', endTime: '21:00', location: 'Turf Pitch A' },
      ],
    },
    {
      id: 'demo-evt-city-marathon',
      organiserId: 'demo-org-sports-committee',
      title: 'Marathon',
      description:
        'Annual sunrise 5K Fun Run and 10K Timed Campus-to-Lake Marathon supporting student fitness and green mobility. Includes timing bibs, hydration zones, and finisher medals.',
      imageUrl: IMG.sports,
      venue: 'University Main Gate to Lakeside Boulevard',
      category: 'Sports & Fitness',
      startOffsetHours: -24 * 25,
      durationHours: 5,
      deadlineOffsetHours: -24 * 27,
      capacity: 600,
      eventMode: 'offline',
      entryFee: 200,
      currency: 'INR',
      tags: ['Marathon', '10K', 'Fitness', 'Completed'],
      status: 'completed',
      confirmedParticipantIds: [P[3], P[8], P[5], P[1], P[9], P[4]],
      checkedInParticipantIds: [P[3], P[8], P[5], P[1], P[9]],
      certificateTemplate: 'classic',
      schedule: [
        { title: 'Bib Pickup & Warm-Up Stretch', description: 'QR check-in and guided dynamic warm-up.', startTime: '05:30', endTime: '06:15', location: 'Main Gate Plaza' },
        { title: '10K Timed Flag-Off', description: 'Official chip-timed lakeside course.', startTime: '06:30', endTime: '08:30', location: 'Lakeside Route' },
        { title: 'Finisher Medals & Recovery Breakfast', description: 'Podium timings and healthy refreshments.', startTime: '08:45', endTime: '10:00', location: 'Athletics Track' },
      ],
      feedback: [
        {
          participantId: P[3],
          rating: 5,
          contentRating: 5,
          organisationRating: 5,
          comment: 'Hydration stations every 2 km and accurate chip timings. Best-run campus marathon yet.',
          wouldRecommend: true,
        },
        {
          participantId: P[8],
          rating: 4,
          contentRating: 5,
          organisationRating: 4,
          comment: 'Energizing morning crowd and zero-plastic water cups!',
          wouldRecommend: true,
        },
      ],
      lostFound: [
        {
          reporterId: P[3],
          reportType: 'lost',
          itemName: 'Blue Sports Running Watch (Garmin Strap)',
          description: 'Dropped near the baggage counter right after the 10K cooldown.',
          locationHint: 'Main Gate Baggage Tent',
          contactNote: 'Demo Desk Note — Contact verified via runner bib.',
          status: 'returned',
          moderationNote: 'Matched with race steward log and returned to runner.',
        },
      ],
    },
    {
      id: 'demo-evt-chess-competition',
      organiserId: 'demo-org-sports-committee',
      title: 'Chess Competition',
      description:
        'Seven-round Swiss-system rapid chess championship (15+10 time control) open to rated and unrated collegiate players with live DGT top boards.',
      imageUrl: IMG.workshop,
      venue: 'Indoor Recreation Hall, 2nd Floor',
      category: 'Sports & Fitness',
      startOffsetHours: 24 * 10,
      durationHours: 7,
      deadlineOffsetHours: 24 * 8,
      capacity: 64,
      eventMode: 'offline',
      entryFee: 100,
      currency: 'INR',
      tags: ['Chess', 'Rapid Swiss', 'Indoor'],
      status: 'published',
      confirmedParticipantIds: [P[9], P[0], P[6]],
      schedule: [
        { title: 'Player Pairing & Clock Check', description: 'Swiss Round 1 pairings posted after QR check-in.', startTime: '09:00', endTime: '09:45', location: 'Recreation Hall' },
        { title: 'Rounds 1–4 (Rapid 15+10)', description: 'Morning Swiss rounds.', startTime: '10:00', endTime: '13:00', location: 'Recreation Hall' },
        { title: 'Rounds 5–7 & Arbiter Awards', description: 'Decisive afternoon rounds and top-3 medals.', startTime: '14:00', endTime: '16:30', location: 'Recreation Hall' },
      ],
    },

    // 5. CULTURAL AND ENTERTAINMENT (4 events)
    {
      id: 'demo-evt-music-festival',
      organiserId: 'demo-org-cultural-committee',
      title: 'Music Festival',
      description:
        'Two-evening outdoor indie, electronic, and acoustic music festival showcasing 14 student bands and guest independent artists with curated food stalls.',
      imageUrl: IMG.music,
      venue: 'Open-Air Meadow Stage, South Campus',
      category: 'Cultural & Entertainment',
      startOffsetHours: 24 * 27,
      durationHours: 30,
      deadlineOffsetHours: 24 * 25,
      capacity: 800,
      eventMode: 'offline',
      entryFee: 499,
      currency: 'INR',
      tags: ['Live Music', 'Indie', 'Multi-Day', 'Festival'],
      status: 'published',
      confirmedParticipantIds: [P[4], P[1], P[11], P[2], P[3]],
      schedule: [
        { title: 'Sunset Acoustic Sets', description: 'Solo singer-songwriters and unplugged duos.', startTime: '16:30', endTime: '18:30', location: 'Meadow Stage' },
        { title: 'Indie Band Showcase', description: 'Four visiting collegiate indie rock bands.', startTime: '18:45', endTime: '20:45', location: 'Meadow Stage' },
        { title: 'Headline Live Electronic Set', description: 'Closing audiovisual set under stage beams.', startTime: '21:00', endTime: '22:30', location: 'Meadow Stage' },
      ],
      announcement: {
        title: 'Stage Lineup & Soundcheck Timings Finalized',
        message: 'Gates open at 16:00. Keep your brightness turned up when showing your JustEvent QR pass at the South Meadow entry.',
        priority: 'info',
      },
    },
    {
      id: 'demo-evt-dance-competition',
      organiserId: 'demo-org-cultural-committee',
      title: 'Dance Competition',
      description:
        'High-energy street, hip-hop, contemporary, and classical fusion choreography face-off judged by national dance collective choreographers.',
      imageUrl: IMG.music,
      venue: 'Performing Arts Center, Main Stage',
      category: 'Cultural & Entertainment',
      startOffsetHours: 24 * 15,
      durationHours: 6,
      deadlineOffsetHours: 24 * 12,
      capacity: 350,
      eventMode: 'offline',
      entryFee: 150,
      currency: 'INR',
      tags: ['Dance', 'Choreography', 'Competition'],
      status: 'published',
      confirmedParticipantIds: [P[4], P[11], P[1]],
      schedule: [
        { title: 'Solo & Duet Qualifiers', description: 'Contemporary and freestyle showcases.', startTime: '13:00', endTime: '15:30', location: 'Main Stage' },
        { title: 'Crew Battles & Grand Finale', description: 'Group choreography finals and judges cypher.', startTime: '16:00', endTime: '19:00', location: 'Main Stage' },
      ],
    },
    {
      id: 'demo-evt-photography-exhibition',
      organiserId: 'demo-org-cultural-committee',
      title: 'Photography Exhibition',
      description:
        'Curated gallery exhibition presenting 90 student photographs exploring urban architecture, campus life, and nocturnal light, accompanied by a darkroom walk-through.',
      imageUrl: IMG.workshop,
      venue: 'Fine Arts Gallery Wing (Free Entry)',
      category: 'Cultural & Entertainment',
      startOffsetHours: -3, // Ongoing right now!
      durationHours: 30,
      deadlineOffsetHours: 24 * 1,
      capacity: 140,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Photography', 'Gallery', 'Ongoing', 'Free'],
      status: 'published',
      confirmedParticipantIds: [P[1], P[11], P[4], P[2]],
      checkedInParticipantIds: [P[1], P[11], P[4]],
      schedule: [
        { title: 'Gallery Walk & Curators Note', description: 'Guided commentary on the 2026 visual themes.', startTime: '11:00', endTime: '12:30', location: 'Gallery Hall A' },
        { title: 'Photobook Critiques & Lighting Demo', description: 'Portrait framing and natural-light editing session.', startTime: '14:30', endTime: '16:30', location: 'Gallery Studio' },
      ],
      lostFound: [
        {
          reporterId: P[1],
          reportType: 'found',
          itemName: '52mm Camera Lens Cap (Clip-On)',
          description: 'Found near the Monochrome Architecture display plinth in Gallery Hall A.',
          locationHint: 'Fine Arts Gallery, Hall A',
          contactNote: 'Demo Desk Note — Placed in Gallery Curator drawer.',
          status: 'approved',
          moderationNote: 'Available for collection at Fine Arts Gallery front desk.',
        },
      ],
    },
    {
      id: 'demo-evt-art-design-workshop',
      organiserId: 'demo-org-cultural-committee',
      title: 'Art and Design Workshop',
      description:
        'Small-group studio session combining editorial poster typography, zine printmaking, and digital colour composition. All print supplies included.',
      imageUrl: IMG.workshop,
      venue: 'Design Studio Loft 2A',
      category: 'Cultural & Entertainment',
      startOffsetHours: 24 * 9,
      durationHours: 4,
      deadlineOffsetHours: 24 * 7,
      capacity: 30,
      eventMode: 'offline',
      entryFee: 150,
      currency: 'INR',
      tags: ['Art', 'Typography', 'Workshop'],
      status: 'published',
      confirmedParticipantIds: [P[1], P[11], P[4]],
      schedule: [
        { title: 'Grid Systems & Poster Sketching', description: 'Analogue thumbnails and expressive typography.', startTime: '10:00', endTime: '12:00', location: 'Studio Loft 2A' },
        { title: 'Printmaking & Studio Critique', description: 'Two-colour print pulls and gallery pin-up.', startTime: '12:15', endTime: '14:00', location: 'Studio Loft 2A' },
      ],
    },

    // 6. BUSINESS AND ENTREPRENEURSHIP (3 events)
    {
      id: 'demo-evt-entrepreneurship-summit',
      organiserId: 'demo-org-ecell',
      title: 'Entrepreneurship Summit',
      description:
        'Flagship 2-day founder conference featuring keynote firesides, zero-to-one GTM playbooks, student startup exhibition booths, and venture office hours.',
      imageUrl: IMG.business,
      venue: 'Executive Convention Center (Hybrid)',
      category: 'Business & Entrepreneurship',
      startOffsetHours: 24 * 34,
      durationHours: 32,
      deadlineOffsetHours: 24 * 30,
      capacity: 450,
      eventMode: 'hybrid',
      entryFee: 699,
      currency: 'INR',
      tags: ['Founders', 'GTM', 'Multi-Day', 'Hybrid'],
      status: 'published',
      confirmedParticipantIds: [P[2], P[0], P[5], P[7], P[9]],
      schedule: [
        { title: 'Opening Keynote: Building Resilient SaaS', description: 'Lessons from scaling B2B products from dorm room to Series B.', startTime: '09:30', endTime: '11:00', location: 'Main Convention Hall' },
        { title: 'Startup Expo & Product Booths', description: '35 student and alumni startups showcasing live products.', startTime: '11:30', endTime: '14:00', location: 'Exhibition Concourse' },
        { title: 'Operator Fireside: Pricing & Distribution', description: 'Tactical workshop on enterprise customer discovery.', startTime: '14:30', endTime: '16:30', location: 'Main Convention Hall' },
      ],
      budget: {
        planned: 600000,
        currency: 'INR',
        notes: 'Two-day summit including expo booths and founder dinner.',
        expenses: [
          { category: 'Venue', description: 'Executive Convention Hall & Expo Concourse', amount: 210000, vendor: 'Metro Convention Corp', daysAgo: 10 },
          { category: 'Catering', description: 'Summit coffee bars, lunches & founder dinner', amount: 135000, vendor: 'Artisan Hospitality', daysAgo: 6 },
          { category: 'Speakers', description: 'Keynote flights & hospitality', amount: 85000, vendor: 'Venture Travel', daysAgo: 4 },
        ],
      },
    },
    {
      id: 'demo-evt-business-networking',
      organiserId: 'demo-org-ecell',
      title: 'Business Networking Meetup',
      description:
        'Structured evening mixer connecting student founders, alumni operators, product designers, and engineering leads using topic-based networking tables.',
      imageUrl: IMG.business,
      venue: 'Skyline Terrace Lounge — Business School',
      category: 'Business & Entrepreneurship',
      startOffsetHours: 24 * 6,
      durationHours: 3,
      deadlineOffsetHours: 24 * 4,
      capacity: 80,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Networking', 'Alumni', 'Free'],
      status: 'published',
      confirmedParticipantIds: [P[2], P[5], P[1], P[7]],
      schedule: [
        { title: 'Interest-Matched Roundtable Introductions', description: 'Curated 15-minute rotations by industry interest.', startTime: '18:00', endTime: '19:30', location: 'Skyline Lounge' },
        { title: 'Open Networking & Coffee Mixer', description: 'Follow-up discussions and collaboration board.', startTime: '19:30', endTime: '21:00', location: 'Skyline Terrace' },
      ],
    },
    {
      id: 'demo-evt-investor-pitch-day',
      organiserId: 'demo-org-ecell',
      title: 'Investor Pitch Day',
      description:
        'Completed Demo Day for the Spring campus incubator cohort—10 vetted student startups presented live traction metrics to 18 seed funds and angel syndicates.',
      imageUrl: IMG.business,
      venue: 'Boardroom Pavilion, Innovation Hub',
      category: 'Business & Entrepreneurship',
      startOffsetHours: -24 * 9,
      durationHours: 5,
      deadlineOffsetHours: -24 * 12,
      capacity: 90,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Demo Day', 'Investors', 'Completed'],
      status: 'completed',
      confirmedParticipantIds: [P[2], P[0], P[5], P[7], P[9]],
      checkedInParticipantIds: [P[2], P[0], P[5], P[7]],
      certificateTemplate: 'modern',
      schedule: [
        { title: 'Cohort Showcase (Startups 1–5)', description: 'Live product demos & financial Q&A.', startTime: '10:00', endTime: '12:00', location: 'Boardroom Pavilion' },
        { title: 'Cohort Showcase (Startups 6–10) & Investor Mixer', description: 'Final pitches followed by partner office hours.', startTime: '13:00', endTime: '15:00', location: 'Boardroom Pavilion' },
      ],
      feedback: [
        {
          participantId: P[2],
          rating: 5,
          contentRating: 5,
          organisationRating: 5,
          comment: 'Direct, candid feedback from seed investors and seamless check-in for our entire cohort.',
          wouldRecommend: true,
        },
      ],
    },

    // 7. SOCIAL AND COMMUNITY (3 events)
    {
      id: 'demo-evt-blood-donation-camp',
      organiserId: 'demo-org-innovation-society',
      title: 'Blood Donation Camp',
      description:
        'Campus-wide voluntary blood donation drive conducted with certified Red Cross medical teams, pre-donation health screening, and recovery refreshments.',
      imageUrl: IMG.community,
      venue: 'Campus Health Center & Red Cross Pavilion',
      category: 'Social & Community',
      startOffsetHours: 24 * 4,
      durationHours: 7,
      deadlineOffsetHours: 24 * 3,
      capacity: 250,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Healthcare', 'Voluntary', 'Free', 'Community'],
      status: 'published',
      confirmedParticipantIds: [P[8], P[3], P[5], P[11]],
      schedule: [
        { title: 'Donor QR Check-In & Haemoglobin Screening', description: 'Quick medical verification by nursing staff.', startTime: '09:00', endTime: '12:30', location: 'Health Center Wing A' },
        { title: 'Afternoon Donor Slots & Certificate Desk', description: 'Staggered donor slots and recovery lounge.', startTime: '13:00', endTime: '16:00', location: 'Health Center Wing A' },
      ],
      announcement: {
        title: 'Pre-Donation Hydration Reminder',
        message: 'Please have a balanced breakfast and drink plenty of water before arriving for your scheduled slot.',
        priority: 'urgent',
      },
    },
    {
      id: 'demo-evt-environmental-drive',
      organiserId: 'demo-org-innovation-society',
      title: 'Environmental Awareness Drive',
      description:
        'Weekend native tree-plantation and zero-waste campus audit organized with student sustainability clubs. Saplings, gloves, and refreshments provided.',
      imageUrl: IMG.community,
      venue: 'Botanical Lawn & East Lake Trail',
      category: 'Social & Community',
      startOffsetHours: 24 * 17,
      durationHours: 5,
      deadlineOffsetHours: 24 * 15,
      capacity: 180,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Sustainability', 'Plantation', 'Outdoor', 'Free'],
      status: 'published',
      confirmedParticipantIds: [P[8], P[1], P[4], P[9]],
      schedule: [
        { title: 'Volunteer Briefing & Supply Distribution', description: 'Collect saplings, gloves, and route maps.', startTime: '07:30', endTime: '08:15', location: 'Botanical Lawn' },
        { title: 'Native Tree Plantation & Trail Cleanup', description: 'Team-based planting across 4 designated green zones.', startTime: '08:15', endTime: '11:30', location: 'East Lake Trail' },
        { title: 'Impact Count & Sustainability Pledge', description: 'Group tally and reusable bottle distribution.', startTime: '11:30', endTime: '12:30', location: 'Botanical Lawn' },
      ],
    },
    {
      id: 'demo-evt-community-volunteering',
      organiserId: 'demo-org-innovation-society',
      title: 'Community Volunteering Event',
      description:
        'Completed neighborhood STEM literacy and digital skills outreach where university volunteers taught basic coding and safe internet habits to local middle-school students.',
      imageUrl: IMG.community,
      venue: 'District Public Library & Community Center',
      category: 'Social & Community',
      startOffsetHours: -24 * 15,
      durationHours: 6,
      deadlineOffsetHours: -24 * 17,
      capacity: 100,
      eventMode: 'offline',
      entryFee: 0,
      currency: 'INR',
      tags: ['Volunteering', 'STEM Outreach', 'Completed', 'Free'],
      status: 'completed',
      confirmedParticipantIds: [P[8], P[0], P[5], P[7], P[11]],
      checkedInParticipantIds: [P[8], P[0], P[5], P[7], P[11]],
      certificateTemplate: 'minimal',
      schedule: [
        { title: 'Volunteer Orientation & Workbook Setup', description: 'Assign teaching pairs and activity tables.', startTime: '09:30', endTime: '10:30', location: 'Community Library' },
        { title: 'Interactive STEM & Coding Sessions', description: 'Guided block-coding and digital safety labs.', startTime: '10:30', endTime: '14:30', location: 'Library Activity Rooms' },
      ],
      feedback: [
        {
          participantId: P[8],
          rating: 5,
          contentRating: 5,
          organisationRating: 5,
          comment: 'Over 80 school students built their first interactive web page! Incredibly rewarding Saturday.',
          wouldRecommend: true,
        },
        {
          participantId: P[7],
          rating: 5,
          contentRating: 5,
          organisationRating: 5,
          comment: 'Well-prepared workbooks and effortless volunteer attendance verification.',
          wouldRecommend: true,
        },
      ],
      lostFound: [
        {
          reporterId: P[8],
          reportType: 'found',
          itemName: 'Canvas Volunteer Tote with Sketchbook',
          description: 'Left on Table 4 after the afternoon wrap-up session.',
          locationHint: 'Community Library, Activity Room 2',
          contactNote: 'Demo Desk Note — Stored in Innovation Society locker.',
          status: 'matched',
          moderationNote: 'Owner confirmed via campus desk; pickup scheduled.',
        },
      ],
    },
  ];

  runTransaction(() => {
    const insertProfile = db.prepare(`
      INSERT OR IGNORE INTO profiles (id, email, password_hash, full_name, role, organization, bio, interests, is_demo, email_confirmed)
      VALUES (?, ?, '!locked', ?, ?, ?, ?, ?, 1, 1)
    `);

    const upsertNetProfile = db.prepare(`
      INSERT OR IGNORE INTO networking_profiles (user_id, opted_in, visibility, headline, bio, interests, company, role_title)
      VALUES (?, 1, 'all_participants', ?, ?, ?, ?, ?)
    `);

    for (const org of demoOrganisers) {
      insertProfile.run(
        org.id,
        org.email,
        org.fullName,
        'organiser',
        org.organization,
        org.bio,
        JSON.stringify(org.interests),
      );
    }

    for (const part of demoParticipants) {
      insertProfile.run(
        part.id,
        part.email,
        part.fullName,
        'participant',
        part.institution,
        part.bio,
        JSON.stringify(part.interests),
      );
      upsertNetProfile.run(
        part.id,
        part.headline,
        part.bio,
        JSON.stringify(part.interests),
        part.institution,
        part.roleTitle,
      );
    }

    const insertEvent = db.prepare(`
      INSERT OR IGNORE INTO events (
        id, organiser_id, title, description, image_url, venue,
        event_date, end_date, registration_deadline, capacity,
        category, event_mode, entry_fee, currency, tags, status, is_demo
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    const insertSchedule = db.prepare(`
      INSERT INTO event_schedule (id, event_id, title, description, start_time, end_time, location, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertReg = db.prepare(`
      INSERT OR IGNORE INTO registrations (
        id, event_id, participant_id, registration_code, qr_token,
        status, waitlist_position, checked_in, checked_in_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertAnnouncement = db.prepare(`
      INSERT INTO announcements (id, event_id, organiser_id, title, message, priority)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const insertBudget = db.prepare(`
      INSERT OR IGNORE INTO event_budgets (event_id, planned_budget, currency, notes)
      VALUES (?, ?, ?, ?)
    `);

    const insertExpense = db.prepare(`
      INSERT INTO event_expenses (id, event_id, category, description, amount, expense_date, vendor, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertFeedback = db.prepare(`
      INSERT OR IGNORE INTO event_feedback (
        id, event_id, participant_id, rating, content_rating, organisation_rating, comment, would_recommend
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertLostFound = db.prepare(`
      INSERT INTO lost_found_items (
        id, event_id, reporter_id, report_type, item_name, description,
        location_hint, contact_note, status, moderation_note, moderated_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertCert = db.prepare(`
      INSERT OR IGNORE INTO certificates (
        id, registration_id, event_id, participant_id, certificate_code, template, status, issued_by
      )
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
    `);

    let regSeq = 1001;

    for (const ev of demoEvents) {
      // Enforce internal consistency: confirmed <= capacity, checkedIn subset of confirmed
      const safeConfirmed = ev.confirmedParticipantIds.slice(0, ev.capacity);
      const checkedInSet = new Set(
        (ev.checkedInParticipantIds || []).filter((uid) => safeConfirmed.includes(uid)),
      );
      const eventStartIso = isoFromHours(ev.startOffsetHours);
      const eventEndIso = isoFromHours(ev.startOffsetHours + ev.durationHours);
      const deadlineIso = isoFromHours(ev.deadlineOffsetHours);

      insertEvent.run(
        ev.id,
        ev.organiserId,
        ev.title,
        ev.description,
        ev.imageUrl,
        ev.venue,
        eventStartIso,
        eventEndIso,
        deadlineIso,
        ev.capacity,
        ev.category,
        ev.eventMode,
        ev.entryFee,
        ev.currency,
        JSON.stringify(ev.tags),
        ev.status,
      );

      ev.schedule.forEach((s, idx) => {
        insertSchedule.run(generateId(), ev.id, s.title, s.description, s.startTime, s.endTime, s.location, idx);
      });

      if (ev.announcement) {
        insertAnnouncement.run(
          generateId(),
          ev.id,
          ev.organiserId,
          ev.announcement.title,
          ev.announcement.message,
          ev.announcement.priority,
        );
      }

      for (const participantId of safeConfirmed) {
        const regId = generateId();
        const isCheckedIn = checkedInSet.has(participantId);
        const checkedInAt = isCheckedIn ? isoFromHours(ev.startOffsetHours + 0.5) : null;
        const regCode = `JE-DM${regSeq++}`;
        insertReg.run(
          regId,
          ev.id,
          participantId,
          regCode,
          generateQrToken(),
          'confirmed',
          null,
          isCheckedIn ? 1 : 0,
          checkedInAt,
        );

        // Issue verified digital certificates for checked-in attendees of completed events
        if (ev.status === 'completed' && isCheckedIn) {
          const certCode =
            ev.id === 'demo-evt-cybersecurity-conf' && participantId === P[6]
              ? 'JE-CERT-DEMO2026'
              : generateCertificateCode();
          insertCert.run(
            generateId(),
            regId,
            ev.id,
            participantId,
            certCode,
            ev.certificateTemplate || 'classic',
            ev.organiserId,
          );
        }
      }

      if (ev.waitlistedParticipantIds && safeConfirmed.length >= ev.capacity) {
        ev.waitlistedParticipantIds.forEach((participantId, idx) => {
          insertReg.run(
            generateId(),
            ev.id,
            participantId,
            `JE-DM${regSeq++}`,
            null,
            'waitlisted',
            idx + 1,
            0,
            null,
          );
        });
      }

      if (ev.budget) {
        insertBudget.run(ev.id, ev.budget.planned, ev.budget.currency, ev.budget.notes);
        for (const exp of ev.budget.expenses) {
          insertExpense.run(
            generateId(),
            ev.id,
            exp.category,
            exp.description,
            exp.amount,
            dateOnlyDaysAgo(exp.daysAgo),
            exp.vendor,
            ev.organiserId,
          );
        }
      }

      if (ev.feedback) {
        for (const fb of ev.feedback) {
          if (checkedInSet.has(fb.participantId)) {
            insertFeedback.run(
              generateId(),
              ev.id,
              fb.participantId,
              fb.rating,
              fb.contentRating,
              fb.organisationRating,
              fb.comment,
              fb.wouldRecommend ? 1 : 0,
            );
          }
        }
      }

      if (ev.lostFound) {
        for (const lf of ev.lostFound) {
          insertLostFound.run(
            generateId(),
            ev.id,
            lf.reporterId,
            lf.reportType,
            lf.itemName,
            lf.description,
            lf.locationHint,
            lf.contactNote,
            lf.status,
            lf.moderationNote,
            ev.organiserId,
          );
        }
      }
    }

    // Also mark the original 4 showcase rows as is_demo = 1 if they exist so all demo records are consistently flagged
    db.prepare(`UPDATE profiles SET is_demo = 1 WHERE password_hash = '!locked'`).run();
    db.prepare(`UPDATE events SET is_demo = 1 WHERE organiser_id = 'org-showcase-justevent'`).run();
  });
}
