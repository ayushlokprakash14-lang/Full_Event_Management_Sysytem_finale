import { jsPDF } from 'jspdf';
import { formatEventDate } from './api';
import type { AgendaBookmark, CertificateItem, EventBudgetSummary, ImpactReport } from '../types';

export function downloadCertificatePdf(cert: CertificateItem): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const w = doc.internal.pageSize.getWidth();
  const h = doc.internal.pageSize.getHeight();
  const tpl = cert.template || 'classic';

  if (tpl === 'classic') {
    doc.setFillColor(7, 11, 20);
    doc.rect(0, 0, w, h, 'F');
    doc.setDrawColor(51, 65, 85);
    doc.setLineWidth(2);
    doc.rect(28, 28, w - 56, h - 56);
    doc.setDrawColor(79, 70, 229);
    doc.setLineWidth(1);
    doc.rect(40, 40, w - 80, h - 80);

    doc.setTextColor(129, 140, 248);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('JUSTEVENT  ·  CERTIFICATE OF PARTICIPATION', w / 2, 102, { align: 'center' });

    doc.setTextColor(148, 163, 184);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(13);
    doc.text('This certifies that', w / 2, 158, { align: 'center' });

    doc.setTextColor(248, 250, 252);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(34);
    doc.text(cert.participantName, w / 2, 214, { align: 'center' });

    doc.setDrawColor(51, 65, 85);
    doc.line(210, 236, w - 210, 236);

    doc.setTextColor(148, 163, 184);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(13);
    doc.text('verified attendance and participated in', w / 2, 276, { align: 'center' });

    doc.setTextColor(226, 232, 240);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(22);
    doc.text(cert.eventTitle, w / 2, 318, { align: 'center', maxWidth: w - 160 });

    doc.setTextColor(148, 163, 184);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(12);
    doc.text(`${formatEventDate(cert.eventDate)}  ·  ${cert.venue}`, w / 2, 358, { align: 'center' });
  } else if (tpl === 'modern') {
    doc.setFillColor(13, 19, 34);
    doc.rect(0, 0, w, h, 'F');
    doc.setFillColor(79, 70, 229);
    doc.rect(0, 0, 18, h, 'F');
    doc.setDrawColor(30, 41, 59);
    doc.setLineWidth(1);
    doc.rect(44, 34, w - 78, h - 68);

    doc.setTextColor(129, 140, 248);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('JUSTEVENT  ·  VERIFIED CREDENTIAL', 78, 92);

    doc.setTextColor(248, 250, 252);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(36);
    doc.text(cert.participantName, 78, 186);

    doc.setTextColor(148, 163, 184);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(13);
    doc.text('Awarded for verified attendance at', 78, 234);

    doc.setTextColor(226, 232, 240);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(22);
    doc.text(cert.eventTitle, 78, 272, { maxWidth: w - 160 });

    doc.setTextColor(148, 163, 184);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(12);
    doc.text(`${formatEventDate(cert.eventDate)}  ·  ${cert.venue}`, 78, 316);
  } else {
    // Minimal print-friendly light editorial template
    doc.setFillColor(248, 250, 252);
    doc.rect(0, 0, w, h, 'F');
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(1.5);
    doc.rect(34, 34, w - 68, h - 68);

    doc.setTextColor(79, 70, 229);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('JUSTEVENT  ·  CERTIFICATE OF PARTICIPATION', w / 2, 98, { align: 'center' });

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(34);
    doc.text(cert.participantName, w / 2, 206, { align: 'center' });

    doc.setDrawColor(203, 213, 225);
    doc.line(240, 228, w - 240, 228);

    doc.setTextColor(71, 85, 105);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(13);
    doc.text('Verified participant in', w / 2, 268, { align: 'center' });

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(22);
    doc.text(cert.eventTitle, w / 2, 310, { align: 'center', maxWidth: w - 160 });

    doc.setTextColor(100, 116, 139);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(12);
    doc.text(`${formatEventDate(cert.eventDate)}  ·  ${cert.venue}`, w / 2, 348, { align: 'center' });
  }

  // Footer metadata
  const isLight = tpl === 'minimal';
  doc.setTextColor(isLight ? 100 : 148, isLight ? 116 : 163, isLight ? 139 : 184);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text('ORGANISED BY', 78, h - 114);
  doc.setTextColor(isLight ? 15 : 241, isLight ? 23 : 245, isLight ? 42 : 249);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(
    `${cert.organiserName}${cert.organiserOrganization ? ` (${cert.organiserOrganization})` : ''}`,
    78,
    h - 94,
  );

  doc.setTextColor(isLight ? 100 : 148, isLight ? 116 : 163, isLight ? 139 : 184);
  doc.setFont('courier', 'normal');
  doc.setFontSize(10);
  doc.text('VERIFICATION ID', w - 78, h - 114, { align: 'right' });
  doc.setTextColor(79, 70, 229);
  doc.setFont('courier', 'bold');
  doc.setFontSize(14);
  doc.text(cert.certificateCode, w - 78, h - 94, { align: 'right' });

  doc.setTextColor(isLight ? 100 : 148, isLight ? 116 : 163, isLight ? 139 : 184);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const verifyPath = `${window.location.origin}/verify/${cert.certificateCode}`;
  doc.text(`Verify online: ${verifyPath}  ·  Issued ${formatEventDate(cert.issuedAt)}`, w / 2, h - 54, {
    align: 'center',
  });

  doc.save(`JustEvent-Certificate-${cert.certificateCode}.pdf`);
}

export function downloadImpactReportPdf(report: ImpactReport): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const w = doc.internal.pageSize.getWidth();
  let y = 54;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  doc.text('JustEvent — Post-Event Impact Report', 48, y);
  y += 24;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(79, 70, 229);
  doc.text(report.event.title, 48, y, { maxWidth: w - 96 });
  y += 20;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `${formatEventDate(report.event.eventDate)}  ·  ${report.event.venue}  ·  Category: ${report.event.category}  ·  Status: ${report.event.status}`,
    48,
    y,
  );
  y += 16;
  doc.text(
    `Organiser: ${report.event.organiserName}${report.event.organiserOrganization ? ` (${report.event.organiserOrganization})` : ''}  ·  Generated ${formatEventDate(report.generatedAt)}`,
    48,
    y,
  );
  y += 24;

  doc.setDrawColor(226, 232, 240);
  doc.line(48, y, w - 48, y);
  y += 22;

  const drawSection = (title: string, rows: [string, string][]) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(title, 48, y);
    y += 18;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    for (const [label, val] of rows) {
      doc.setTextColor(71, 85, 105);
      doc.text(label, 56, y);
      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'bold');
      doc.text(val, w - 56, y, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      y += 16;
    }
    y += 12;
  };

  drawSection('1. Attendance Summary', [
    ['Maximum Event Capacity', String(report.event.capacity)],
    ['Confirmed Registrations', String(report.attendance.confirmed)],
    ['Waitlisted Registrations', String(report.attendance.waitlisted)],
    ['Verified QR Check-Ins', String(report.attendance.checkedIn)],
    ['Attendance Rate (Checked-In / Confirmed)', `${report.attendance.attendanceRate}%`],
    ['Capacity Utilization (Checked-In / Capacity)', `${report.attendance.capacityUtilization}%`],
  ]);

  drawSection('2. Participant Engagement', [
    ['Personal Agenda Session Bookmarks', String(report.engagement.sessionBookmarks)],
    ['Organiser Announcements Broadcast', String(report.engagement.announcementsPublished)],
    ['Active Digital Certificates Issued', String(report.engagement.certificatesIssued)],
    ['Feedback Responses Submitted', `${report.engagement.feedbackResponses} (${report.engagement.feedbackResponseRate}%)`],
  ]);

  drawSection('3. Satisfaction & Feedback Metrics', [
    ['Overall Average Rating', `${report.satisfaction.averageRating} / 5.0`],
    ['Content Quality Rating', `${report.satisfaction.averageContentRating} / 5.0`],
    ['Organisation & Logistics Rating', `${report.satisfaction.averageOrganisationRating} / 5.0`],
    ['Would Recommend Event', `${report.satisfaction.recommendationRate}%`],
  ]);

  if (report.feedbackList.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text('4. Attendee Feedback Highlights', 48, y);
    y += 18;

    for (const fb of report.feedbackList.slice(0, 8)) {
      if (y > 760) {
        doc.addPage();
        y = 54;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text(`${fb.participantName || 'Participant'} — ${fb.rating}/5 stars`, 56, y);
      y += 14;
      if (fb.comment) {
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(71, 85, 105);
        const lines = doc.splitTextToSize(fb.comment, w - 112) as string[];
        doc.text(lines, 56, y);
        y += lines.length * 13 + 8;
      } else {
        y += 6;
      }
    }
  }

  doc.save(`JustEvent-Impact-Report-${report.event.id.slice(0, 8)}.pdf`);
}

export function downloadBudgetReportPdf(budget: EventBudgetSummary): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const w = doc.internal.pageSize.getWidth();
  let y = 54;

  const fmt = (n: number) => `${budget.currency} ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  doc.text('JustEvent — Event Budget & Expense Report', 48, y);
  y += 24;

  doc.setFontSize(13);
  doc.setTextColor(79, 70, 229);
  doc.text(budget.eventTitle, 48, y);
  y += 24;

  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  const summaryRows: [string, string][] = [
    ['Planned Budget', fmt(budget.plannedBudget)],
    ['Actual Recorded Expenses', fmt(budget.actualExpenses)],
    ['Remaining Balance', fmt(budget.remainingBalance)],
    ['Budget Utilization', `${budget.utilizationPercent}%`],
  ];
  for (const [k, v] of summaryRows) {
    doc.setFont('helvetica', 'normal');
    doc.text(k, 56, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(v, w - 56, y, { align: 'right' });
    doc.setTextColor(71, 85, 105);
    y += 16;
  }

  y += 18;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('Category Breakdown', 48, y);
  y += 18;
  doc.setFontSize(10);
  for (const cat of budget.categoryBreakdown) {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(`${cat.category} (${cat.sharePercent}%)`, 56, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(fmt(cat.amount), w - 56, y, { align: 'right' });
    y += 15;
  }

  y += 18;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Itemized Expenses', 48, y);
  y += 18;
  doc.setFontSize(9);
  for (const ex of budget.expenses) {
    if (y > 760) {
      doc.addPage();
      y = 54;
    }
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(`${ex.expenseDate}  ·  ${ex.category}  ·  ${ex.description.slice(0, 48)}`, 56, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(fmt(ex.amount), w - 56, y, { align: 'right' });
    y += 15;
  }

  doc.save(`JustEvent-Budget-${budget.eventId.slice(0, 8)}.pdf`);
}

export function downloadBudgetCsv(budget: EventBudgetSummary): void {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = [
    'Date,Category,Description,Vendor,Amount,Currency',
    ...budget.expenses.map((e) =>
      [e.expenseDate, esc(e.category), esc(e.description), esc(e.vendor), e.amount.toFixed(2), budget.currency].join(','),
    ),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `JustEvent-Budget-${budget.eventId.slice(0, 8)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadAgendaIcs(item: AgendaBookmark): void {
  const datePart = item.eventDate.slice(0, 10).replace(/-/g, '');
  const fmtTime = (t: string) => `${t.replace(':', '')}00`;
  const uid = `${item.id}@justevent`;
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//JustEvent//Personal Agenda//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTART:${datePart}T${fmtTime(item.startTime)}`,
    `DTEND:${datePart}T${fmtTime(item.endTime)}`,
    `SUMMARY:${item.sessionTitle} (${item.eventTitle})`,
    `LOCATION:${item.location} — ${item.eventVenue}`,
    `DESCRIPTION:${item.sessionDescription || 'Bookmarked JustEvent session'}`,
    ...(item.reminderMinutes > 0
      ? [
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          `TRIGGER:-PT${item.reminderMinutes}M`,
          `DESCRIPTION:Upcoming session: ${item.sessionTitle}`,
          'END:VALARM',
        ]
      : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `JustEvent-${item.sessionTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}.ics`;
  a.click();
  URL.revokeObjectURL(url);
}
