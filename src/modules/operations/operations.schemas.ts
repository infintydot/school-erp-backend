import { z } from 'zod';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const payMonthRegex = /^\d{4}-(0[1-9]|1[0-2])$/;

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

export const generatePayrollSchema = z.object({
  staffId: z.string().uuid(),
  payMonth: z.string().regex(payMonthRegex, 'payMonth must be YYYY-MM'),
  workingDays: z.number().int().min(1).max(31).default(26),
  lopDays: z.number().int().min(0).max(31).default(0),
  grossMinorUnits: z.number().int().min(0),
  pfPercentage: z.number().min(0).max(25).default(12),
  otherDeductionsMinorUnits: z.number().int().min(0).default(0),
  markAsPaid: z.boolean().default(false),
});

// --- Expenses & Inventory ---

export const createExpenseSchema = z.object({
  category: z.enum(['electricity', 'bus_fuel', 'maintenance', 'supplies', 'other']),
  description: z.string().trim().min(3).max(400),
  amountMinorUnits: z.number().int().positive(),
  expenseDate: z.string().regex(isoDateRegex, 'expenseDate must be YYYY-MM-DD'),
  vendorName: z.string().trim().max(120).nullable().optional(),
  invoiceRef: z.string().trim().max(80).nullable().optional(),
});

export const createInventoryItemSchema = z.object({
  sku: z.string().trim().min(2).max(40).toUpperCase(),
  name: z.string().trim().min(2).max(160),
  category: z.enum(['uniform', 'book', 'library_asset', 'sports_asset', 'lab_equipment']),
  quantityInStock: z.number().int().min(0).default(0),
  reorderLevel: z.number().int().min(0).default(10),
  unitCostMinorUnits: z.number().int().min(0).default(0),
});

export const adjustInventorySchema = z.object({
  delta: z.number().int().refine((v) => v !== 0, 'delta cannot be zero'),
});

// --- Transport & Live Bus Tracking ---

export const busStopSchema = z.object({
  name: z.string().trim().min(2).max(120),
  seq: z.number().int().min(1),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  etaMinutes: z.number().int().min(0).max(300),
});

export const createBusRouteSchema = z.object({
  routeCode: z.string().trim().min(2).max(24).toUpperCase(),
  routeName: z.string().trim().min(2).max(120),
  vehicleNumber: z.string().trim().min(4).max(30).toUpperCase(),
  driverName: z.string().trim().min(2).max(100),
  driverPhone: z.string().trim().min(7).max(20),
  stops: z.array(busStopSchema).max(50).default([]),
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
export type GeneratePayrollInput = z.infer<typeof generatePayrollSchema>;
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type CreateInventoryItemInput = z.infer<typeof createInventoryItemSchema>;
export type AdjustInventoryInput = z.infer<typeof adjustInventorySchema>;
export type CreateBusRouteInput = z.infer<typeof createBusRouteSchema>;
export type AssignStudentBusInput = z.infer<typeof assignStudentBusSchema>;
export type IngestBusGpsInput = z.infer<typeof ingestBusGpsSchema>;
