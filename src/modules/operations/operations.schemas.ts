import { z } from 'zod';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const payMonthRegex = /^\d{4}-(0[1-9]|1[0-2])$/;
const time24Regex = /^([01]\d|2[0-3]):[0-5]\d$/;

// --- Staff HR & Payroll ---

export const createLeaveRequestSchema = z.object({
  staffId: z.string().uuid(),
  leaveType: z.enum(['casual', 'sick', 'earned', 'lop']),
  startDate: z.string().regex(isoDateRegex, 'startDate must be YYYY-MM-DD'),
  endDate: z.string().regex(isoDateRegex, 'endDate must be YYYY-MM-DD'),
  daysCount: z.number().int().min(1).max(60),
  reason: z.string().trim().min(3).max(500),
});

export const reviewLeaveSchema = z.object({
  status: z.enum(['approved', 'rejected']),
});

export const recordStaffAttendanceSchema = z.object({
  staffId: z.string().uuid(),
  attendanceDate: z.string().regex(isoDateRegex, 'attendanceDate must be YYYY-MM-DD'),
  checkInTime: z.string().regex(time24Regex, 'checkInTime must be HH:MM').nullable().optional(),
  checkOutTime: z.string().regex(time24Regex, 'checkOutTime must be HH:MM').nullable().optional(),
  status: z.enum(['present', 'absent', 'half_day', 'late', 'on_leave']).default('present'),
  remarks: z.string().trim().max(300).nullable().optional(),
});

export const upsertSalaryStructureSchema = z.object({
  basicMinorUnits: z.number().int().min(0),
  hraMinorUnits: z.number().int().min(0).default(0),
  allowancesMinorUnits: z.number().int().min(0).default(0),
  pfPercentage: z.number().min(0).max(25).default(12),
  esiPercentage: z.number().min(0).max(10).default(0),
  taxMinorUnits: z.number().int().min(0).default(0),
  bankAccountNumber: z.string().trim().max(40).nullable().optional(),
  bankIfsc: z.string().trim().max(20).nullable().optional(),
  panNumber: z.string().trim().max(20).nullable().optional(),
});

export const createHolidaySchema = z.object({
  name: z.string().trim().min(2).max(120),
  holidayDate: z.string().regex(isoDateRegex, 'holidayDate must be YYYY-MM-DD'),
  holidayType: z.enum(['public', 'school', 'optional']).default('public'),
  description: z.string().trim().max(400).nullable().optional(),
});

export const generatePayrollSchema = z.object({
  staffId: z.string().uuid(),
  payMonth: z.string().regex(payMonthRegex, 'payMonth must be YYYY-MM'),
  workingDays: z.number().int().min(1).max(31).default(26),
  lopDays: z.number().int().min(0).max(31).default(0),
  grossMinorUnits: z.number().int().min(0),
  pfPercentage: z.number().min(0).max(25).default(12),
  // Full total including ESI and tax. The server raises it to the saved ESI + tax when it is lower.
  otherDeductionsMinorUnits: z.number().int().min(0).default(0),
  markAsPaid: z.boolean().default(false),
});

// --- Expenses & Inventory (Dynamic Categories Supported) ---

export const createCategorySchema = z.object({
  name: z.string().trim().min(2, 'Category name must be at least 2 characters').max(60),
});

export const createExpenseSchema = z.object({
  category: z.string().trim().min(2, 'Category is required').max(60),
  description: z.string().trim().min(2).max(400),
  amountMinorUnits: z.number().int().positive(),
  expenseDate: z.string().regex(isoDateRegex, 'expenseDate must be YYYY-MM-DD'),
  vendorName: z.string().trim().max(120).nullable().optional(),
  invoiceRef: z.string().trim().max(80).nullable().optional(),
});

export const createInventoryItemSchema = z.object({
  sku: z.string().trim().min(2).max(40).toUpperCase(),
  name: z.string().trim().min(2).max(160),
  category: z.string().trim().min(2, 'Category is required').max(60),
  quantityInStock: z.number().int().min(0).default(0),
  reorderLevel: z.number().int().min(0).default(10),
  unitCostMinorUnits: z.number().int().min(0).default(0),
  purchaseDate: z.string().regex(isoDateRegex, 'purchaseDate must be YYYY-MM-DD').nullable().optional(),
});

export const adjustInventorySchema = z.object({
  delta: z.number().int().refine((v) => v !== 0, 'delta cannot be zero'),
});

// --- Transport & Live Bus Tracking ---

export const busStopSchema = z.object({
  name: z.string().trim().min(2).max(120),
  seq: z.number().int().min(1),
  // Left out when the stop has not been located on a map.
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  etaMinutes: z.number().int().min(0).max(300),
});

export const createBusRouteSchema = z.object({
  routeCode: z.string().trim().min(2).max(24).toUpperCase(),
  routeName: z.string().trim().min(2).max(120),
  vehicleNumber: z.string().trim().min(4).max(30).toUpperCase(),
  driverName: z.string().trim().min(2).max(100),
  driverPhone: z.string().trim().min(7).max(20),
  driverStaffId: z.string().uuid().nullable().optional(),
  stops: z.array(busStopSchema).max(50).default([]),
});

export const updateTripStatusSchema = z.object({
  tripStatus: z.enum(['idle', 'pickup_started', 'at_school', 'drop_started', 'completed']),
});

export const assignStudentBusSchema = z.object({
  studentId: z.string().uuid(),
  routeId: z.string().uuid(),
  pickupStopName: z.string().trim().min(2).max(120),
  dropStopName: z.string().trim().min(2).max(120),
});

export const ingestBusGpsSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  speedKmh: z.number().min(0).max(150).default(0),
  heading: z.number().min(0).max(360).default(0),
});

export type CreateLeaveRequestInput = z.infer<typeof createLeaveRequestSchema>;
export type ReviewLeaveInput = z.infer<typeof reviewLeaveSchema>;
export type RecordStaffAttendanceInput = z.infer<typeof recordStaffAttendanceSchema>;
export type UpsertSalaryStructureInput = z.infer<typeof upsertSalaryStructureSchema>;
export type CreateHolidayInput = z.infer<typeof createHolidaySchema>;
export type GeneratePayrollInput = z.infer<typeof generatePayrollSchema>;
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type CreateInventoryItemInput = z.infer<typeof createInventoryItemSchema>;
export type AdjustInventoryInput = z.infer<typeof adjustInventorySchema>;
export type CreateBusRouteInput = z.infer<typeof createBusRouteSchema>;
export type UpdateTripStatusInput = z.infer<typeof updateTripStatusSchema>;
export type AssignStudentBusInput = z.infer<typeof assignStudentBusSchema>;
export type IngestBusGpsInput = z.infer<typeof ingestBusGpsSchema>;
