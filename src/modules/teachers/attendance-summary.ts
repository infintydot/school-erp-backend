export interface AttendanceSummary {
  totalDays: number;
  presentDays: number;
  absentDays: number;
  lateDays: number;
  /** Present and late days out of every marked day. */
  attendancePercentage: number;
}

/** How many marked days are counted, newest first. Parents and teachers must see the same number. */
export const ATTENDANCE_SUMMARY_DAYS = 90;

export function summarizeAttendance(rows: ReadonlyArray<{ status: string }>): AttendanceSummary {
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  const totalDays = rows.length;
  const presentDays = count('present');
  const lateDays = count('late');
  return {
    totalDays,
    presentDays,
    absentDays: count('absent'),
    lateDays,
    attendancePercentage: totalDays > 0 ? Math.round(((presentDays + lateDays) / totalDays) * 10000) / 100 : 0,
  };
}
