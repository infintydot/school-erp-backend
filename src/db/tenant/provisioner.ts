import { logger } from '../../lib/logger.js';
import { getDirectPool } from '../client.js';
import { quoteIdent } from './schema-name.js';

export interface TenantMigration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Versioned SQL migrations applied inside every isolated `tenant_<slug>` schema.
 * Append new versions as Phases 2–7 introduce domain tables (users, students, fees, marks, etc.).
 * Never mutate an already-released migration version.
 */
export const TENANT_MIGRATIONS: readonly TenantMigration[] = [
  {
    version: 1,
    name: '0001_tenant_baseline',
    sql: `
      CREATE TABLE IF NOT EXISTS school_settings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        school_name TEXT NOT NULL,
        academic_year_current TEXT NOT NULL DEFAULT '2026-2027',
        contact_email TEXT,
        contact_phone TEXT,
        address TEXT,
        branding JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS tenant_audit_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_id TEXT,
        actor_role TEXT,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        request_id TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS tenant_audit_logs_created_at_idx
        ON tenant_audit_logs (created_at);

      CREATE INDEX IF NOT EXISTS tenant_audit_logs_entity_idx
        ON tenant_audit_logs (entity_type, entity_id);
    `,
  },
  {
    version: 2,
    name: '0002_school_master_and_academics',
    sql: `
      CREATE TABLE IF NOT EXISTS academic_years (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        is_current BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS academic_years_name_uidx ON academic_years (name);

      CREATE TABLE IF NOT EXISTS staff_profiles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        auth_user_id TEXT,
        employee_code TEXT NOT NULL,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT,
        designation TEXT NOT NULL,
        primary_role TEXT NOT NULL,
        qualification TEXT,
        date_of_joining DATE,
        photo_url TEXT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS staff_profiles_employee_code_uidx ON staff_profiles (employee_code);
      CREATE UNIQUE INDEX IF NOT EXISTS staff_profiles_email_uidx ON staff_profiles (email);
      CREATE UNIQUE INDEX IF NOT EXISTS staff_profiles_auth_user_id_uidx ON staff_profiles (auth_user_id);
      CREATE INDEX IF NOT EXISTS staff_profiles_role_active_idx ON staff_profiles (primary_role, is_active);

      CREATE TABLE IF NOT EXISTS classes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
        grade_name TEXT NOT NULL,
        section TEXT NOT NULL,
        display_order INTEGER NOT NULL DEFAULT 0,
        capacity INTEGER NOT NULL DEFAULT 40,
        class_teacher_staff_id UUID REFERENCES staff_profiles(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS classes_year_grade_section_uidx
        ON classes (academic_year_id, grade_name, section);
      CREATE INDEX IF NOT EXISTS classes_class_teacher_idx ON classes (class_teacher_staff_id);

      CREATE TABLE IF NOT EXISTS subjects (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        department TEXT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS subjects_code_uidx ON subjects (code);

      CREATE TABLE IF NOT EXISTS subject_teacher_assignments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS sta_year_class_subject_uidx
        ON subject_teacher_assignments (academic_year_id, class_id, subject_id);
      CREATE INDEX IF NOT EXISTS sta_staff_id_idx ON subject_teacher_assignments (staff_id);

      CREATE TABLE IF NOT EXISTS students (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        auth_user_id TEXT,
        admission_number TEXT NOT NULL,
        roll_number TEXT,
        full_name TEXT NOT NULL,
        date_of_birth DATE,
        gender TEXT,
        blood_group TEXT,
        photo_url TEXT,
        class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        parent_name TEXT NOT NULL,
        parent_phone TEXT NOT NULL,
        parent_email TEXT,
        parent_auth_user_id TEXT,
        address TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS students_admission_number_uidx ON students (admission_number);
      CREATE INDEX IF NOT EXISTS students_class_status_idx ON students (class_id, status);
      CREATE INDEX IF NOT EXISTS students_auth_user_id_idx ON students (auth_user_id);
      CREATE INDEX IF NOT EXISTS students_parent_auth_user_id_idx ON students (parent_auth_user_id);

      CREATE TABLE IF NOT EXISTS timetable_slots (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        day_of_week SMALLINT NOT NULL,
        period_number SMALLINT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        room_number TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS timetable_class_day_period_uidx
        ON timetable_slots (class_id, day_of_week, period_number);
      CREATE INDEX IF NOT EXISTS timetable_staff_day_idx ON timetable_slots (staff_id, day_of_week);

      CREATE TABLE IF NOT EXISTS announcements (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'general',
        target_audience TEXT NOT NULL DEFAULT 'all',
        target_class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        published_by_user_id TEXT NOT NULL,
        published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS announcements_audience_published_idx
        ON announcements (target_audience, published_at);
      CREATE INDEX IF NOT EXISTS announcements_target_class_idx ON announcements (target_class_id);
    `,
  },
  {
    version: 3,
    name: '0003_teacher_modules_attendance_marks_doubts_syllabus',
    sql: `
      CREATE TABLE IF NOT EXISTS attendance_records (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        attendance_date DATE NOT NULL,
        status TEXT NOT NULL,
        remarks TEXT,
        marked_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS attendance_student_date_uidx
        ON attendance_records (student_id, attendance_date);
      CREATE INDEX IF NOT EXISTS attendance_class_date_idx
        ON attendance_records (class_id, attendance_date);

      CREATE TABLE IF NOT EXISTS parent_broadcasts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        due_date DATE,
        sent_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS parent_broadcasts_class_created_idx
        ON parent_broadcasts (class_id, created_at);

      CREATE TABLE IF NOT EXISTS behavior_ratings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
        notes TEXT,
        rated_by_user_id TEXT NOT NULL,
        rated_on DATE NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS behavior_ratings_student_date_idx
        ON behavior_ratings (student_id, rated_on);

      CREATE TABLE IF NOT EXISTS pta_appointments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        requested_by_user_id TEXT NOT NULL,
        teacher_staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        scheduled_start TIMESTAMPTZ NOT NULL,
        scheduled_end TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL DEFAULT 'requested',
        parent_agenda TEXT,
        meeting_notes TEXT,
        follow_up_action TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS pta_teacher_status_start_idx
        ON pta_appointments (teacher_staff_id, status, scheduled_start);
      CREATE INDEX IF NOT EXISTS pta_student_start_idx
        ON pta_appointments (student_id, scheduled_start);

      CREATE TABLE IF NOT EXISTS exams (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        exam_type TEXT NOT NULL,
        exam_date DATE NOT NULL,
        max_marks DOUBLE PRECISION NOT NULL DEFAULT 100,
        chapter_topic TEXT,
        created_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS exams_class_subject_date_idx
        ON exams (class_id, subject_id, exam_date);

      CREATE TABLE IF NOT EXISTS exam_marks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        marks_obtained DOUBLE PRECISION NOT NULL,
        percentage DOUBLE PRECISION NOT NULL,
        bucket TEXT NOT NULL,
        is_absent BOOLEAN NOT NULL DEFAULT FALSE,
        remarks TEXT,
        entered_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS exam_marks_exam_student_uidx
        ON exam_marks (exam_id, student_id);
      CREATE INDEX IF NOT EXISTS exam_marks_exam_bucket_idx
        ON exam_marks (exam_id, bucket);
      CREATE INDEX IF NOT EXISTS exam_marks_student_idx
        ON exam_marks (student_id);

      CREATE TABLE IF NOT EXISTS doubt_tickets (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        assigned_staff_id UUID REFERENCES staff_profiles(id) ON DELETE SET NULL,
        chapter_topic TEXT,
        question TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        answer TEXT,
        resolved_by_user_id TEXT,
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS doubt_tickets_subject_status_idx
        ON doubt_tickets (subject_id, status, created_at);
      CREATE INDEX IF NOT EXISTS doubt_tickets_student_idx
        ON doubt_tickets (student_id, created_at);

      CREATE TABLE IF NOT EXISTS syllabus_topics (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        chapter_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        target_date DATE,
        completed_at TIMESTAMPTZ,
        updated_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS syllabus_class_subject_chapter_idx
        ON syllabus_topics (class_id, subject_id, chapter_number);
    `,
  },
  {
    version: 4,
    name: '0004_student_and_parent_portals',
    sql: `
      CREATE TABLE IF NOT EXISTS homework_assignments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        assigned_by_user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        attachment_url TEXT,
        due_date DATE NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS homework_class_due_idx
        ON homework_assignments (class_id, due_date);

      CREATE TABLE IF NOT EXISTS homework_submissions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        homework_id UUID NOT NULL REFERENCES homework_assignments(id) ON DELETE CASCADE,
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'submitted',
        submission_text TEXT,
        attachment_url TEXT,
        submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        teacher_feedback TEXT,
        reviewed_at TIMESTAMPTZ
      );
      CREATE UNIQUE INDEX IF NOT EXISTS homework_submissions_hw_student_uidx
        ON homework_submissions (homework_id, student_id);
      CREATE INDEX IF NOT EXISTS homework_submissions_student_idx
        ON homework_submissions (student_id);

      CREATE TABLE IF NOT EXISTS student_badges (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        badge_code TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        icon TEXT,
        awarded_by_user_id TEXT NOT NULL,
        awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS student_badges_student_awarded_idx
        ON student_badges (student_id, awarded_at);

      CREATE TABLE IF NOT EXISTS library_books (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        isbn TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        category TEXT NOT NULL,
        total_copies INTEGER NOT NULL DEFAULT 1,
        available_copies INTEGER NOT NULL DEFAULT 1,
        digital_url TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS library_books_category_title_idx
        ON library_books (category, title);

      CREATE TABLE IF NOT EXISTS library_loans (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        book_id UUID NOT NULL REFERENCES library_books(id) ON DELETE CASCADE,
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        borrowed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        due_date DATE NOT NULL,
        returned_at TIMESTAMPTZ,
        status TEXT NOT NULL DEFAULT 'borrowed'
      );
      CREATE INDEX IF NOT EXISTS library_loans_student_status_idx
        ON library_loans (student_id, status);

      CREATE TABLE IF NOT EXISTS ai_smart_notes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        exam_id UUID REFERENCES exams(id) ON DELETE SET NULL,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        chapter_topic TEXT NOT NULL,
        target_bucket TEXT NOT NULL,
        summary_keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
        short_answers JSONB NOT NULL DEFAULT '[]'::jsonb,
        bullet_flowchart JSONB NOT NULL DEFAULT '[]'::jsonb,
        hots_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
        reference_links JSONB NOT NULL DEFAULT '[]'::jsonb,
        generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS ai_smart_notes_student_generated_idx
        ON ai_smart_notes (student_id, generated_at);
    `,
  },
  {
    version: 5,
    name: '0005_finance_hr_inventory_transport',
    sql: `
      CREATE TABLE IF NOT EXISTS fee_structures (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
        class_id UUID REFERENCES classes(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        name TEXT NOT NULL,
        amount_minor_units INTEGER NOT NULL CHECK (amount_minor_units >= 0),
        due_date DATE NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS fee_structures_year_class_idx
        ON fee_structures (academic_year_id, class_id);

      CREATE TABLE IF NOT EXISTS student_fee_ledgers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        fee_structure_id UUID REFERENCES fee_structures(id) ON DELETE SET NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        amount_due_minor_units INTEGER NOT NULL CHECK (amount_due_minor_units >= 0),
        amount_paid_minor_units INTEGER NOT NULL DEFAULT 0 CHECK (amount_paid_minor_units >= 0),
        due_date DATE NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS student_fee_ledgers_student_status_idx
        ON student_fee_ledgers (student_id, status);
      CREATE INDEX IF NOT EXISTS student_fee_ledgers_due_date_idx
        ON student_fee_ledgers (due_date, status);

      CREATE TABLE IF NOT EXISTS fee_payments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ledger_id UUID NOT NULL REFERENCES student_fee_ledgers(id) ON DELETE CASCADE,
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        amount_minor_units INTEGER NOT NULL CHECK (amount_minor_units > 0),
        payment_method TEXT NOT NULL,
        gateway_order_id TEXT,
        gateway_payment_id TEXT,
        receipt_number TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'initiated',
        paid_at TIMESTAMPTZ,
        recorded_by_user_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS fee_payments_receipt_number_uidx ON fee_payments (receipt_number);
      CREATE UNIQUE INDEX IF NOT EXISTS fee_payments_gateway_payment_uidx ON fee_payments (gateway_payment_id);
      CREATE INDEX IF NOT EXISTS fee_payments_student_idx ON fee_payments (student_id, created_at);
      CREATE INDEX IF NOT EXISTS fee_payments_ledger_idx ON fee_payments (ledger_id);

      CREATE TABLE IF NOT EXISTS fee_reminder_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ledger_id UUID NOT NULL REFERENCES student_fee_ledgers(id) ON DELETE CASCADE,
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        channel TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        payment_link TEXT,
        triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS fee_reminder_logs_ledger_idx
        ON fee_reminder_logs (ledger_id, triggered_at);

      CREATE TABLE IF NOT EXISTS staff_leave_requests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        leave_type TEXT NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        days_count INTEGER NOT NULL CHECK (days_count > 0),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        reviewed_by_user_id TEXT,
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS staff_leave_staff_status_idx
        ON staff_leave_requests (staff_id, status);

      CREATE TABLE IF NOT EXISTS payroll_runs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        pay_month TEXT NOT NULL,
        working_days INTEGER NOT NULL DEFAULT 26,
        lop_days INTEGER NOT NULL DEFAULT 0,
        gross_minor_units INTEGER NOT NULL CHECK (gross_minor_units >= 0),
        lop_deduction_minor_units INTEGER NOT NULL DEFAULT 0,
        pf_deduction_minor_units INTEGER NOT NULL DEFAULT 0,
        other_deductions_minor_units INTEGER NOT NULL DEFAULT 0,
        net_minor_units INTEGER NOT NULL CHECK (net_minor_units >= 0),
        status TEXT NOT NULL DEFAULT 'finalized',
        payslip_number TEXT NOT NULL,
        paid_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS payroll_runs_staff_month_uidx
        ON payroll_runs (staff_id, pay_month);
      CREATE UNIQUE INDEX IF NOT EXISTS payroll_runs_payslip_number_uidx
        ON payroll_runs (payslip_number);

      CREATE TABLE IF NOT EXISTS school_expenses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        amount_minor_units INTEGER NOT NULL CHECK (amount_minor_units > 0),
        expense_date DATE NOT NULL,
        vendor_name TEXT,
        invoice_ref TEXT,
        recorded_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS school_expenses_date_category_idx
        ON school_expenses (expense_date, category);

      CREATE TABLE IF NOT EXISTS inventory_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        sku TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        quantity_in_stock INTEGER NOT NULL DEFAULT 0 CHECK (quantity_in_stock >= 0),
        reorder_level INTEGER NOT NULL DEFAULT 10,
        unit_cost_minor_units INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS inventory_items_sku_uidx ON inventory_items (sku);
      CREATE INDEX IF NOT EXISTS inventory_items_category_idx ON inventory_items (category);

      CREATE TABLE IF NOT EXISTS bus_routes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        route_code TEXT NOT NULL,
        route_name TEXT NOT NULL,
        vehicle_number TEXT NOT NULL,
        driver_name TEXT NOT NULL,
        driver_phone TEXT NOT NULL,
        stops JSONB NOT NULL DEFAULT '[]'::jsonb,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS bus_routes_code_uidx ON bus_routes (route_code);

      CREATE TABLE IF NOT EXISTS student_bus_assignments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        route_id UUID NOT NULL REFERENCES bus_routes(id) ON DELETE CASCADE,
        pickup_stop_name TEXT NOT NULL,
        drop_stop_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS student_bus_student_uidx ON student_bus_assignments (student_id);
      CREATE INDEX IF NOT EXISTS student_bus_route_idx ON student_bus_assignments (route_id);

      CREATE TABLE IF NOT EXISTS bus_gps_pings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        route_id UUID NOT NULL REFERENCES bus_routes(id) ON DELETE CASCADE,
        latitude DOUBLE PRECISION NOT NULL,
        longitude DOUBLE PRECISION NOT NULL,
        speed_kmh DOUBLE PRECISION NOT NULL DEFAULT 0,
        heading DOUBLE PRECISION NOT NULL DEFAULT 0,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS bus_gps_route_recorded_idx
        ON bus_gps_pings (route_id, recorded_at);
    `,
  },
  {
    version: 6,
    name: '0006_self_service_onboarding_invites',
    sql: `
      CREATE TABLE IF NOT EXISTS onboarding_invites (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        code TEXT NOT NULL,
        target_type TEXT NOT NULL,
        label TEXT NOT NULL,
        class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        default_role TEXT,
        max_uses INTEGER,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS onboarding_invites_code_uidx
        ON onboarding_invites (code);
      CREATE INDEX IF NOT EXISTS onboarding_invites_type_active_idx
        ON onboarding_invites (target_type, is_active);

      CREATE TABLE IF NOT EXISTS onboarding_requests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        invite_id UUID REFERENCES onboarding_invites(id) ON DELETE SET NULL,
        target_type TEXT NOT NULL,
        class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        applicant_name TEXT NOT NULL,
        applicant_email TEXT,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        password_hash TEXT,
        secondary_password_hash TEXT,
        reviewed_by_user_id TEXT,
        reviewed_at TIMESTAMPTZ,
        rejection_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS onboarding_requests_status_type_idx
        ON onboarding_requests (status, target_type, created_at);
      CREATE INDEX IF NOT EXISTS onboarding_requests_class_idx
        ON onboarding_requests (class_id, status);
    `,
  },
  {
    version: 7,
    name: '0007_roles_hr_exams_categories_transport',
    sql: `
      ALTER TABLE staff_profiles
        ADD COLUMN IF NOT EXISTS department TEXT,
        ADD COLUMN IF NOT EXISTS department_permissions TEXT[] NOT NULL DEFAULT '{}';

      ALTER TABLE exams
        ADD COLUMN IF NOT EXISTS start_time TEXT,
        ADD COLUMN IF NOT EXISTS end_time TEXT,
        ADD COLUMN IF NOT EXISTS room_number TEXT,
        ADD COLUMN IF NOT EXISTS invigilator_staff_id UUID REFERENCES staff_profiles(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS instructions TEXT;

      ALTER TABLE fee_reminder_logs
        ADD COLUMN IF NOT EXISTS message TEXT,
        ADD COLUMN IF NOT EXISTS recipient_phone TEXT,
        ADD COLUMN IF NOT EXISTS sent_by_user_id TEXT;

      ALTER TABLE inventory_items
        ADD COLUMN IF NOT EXISTS purchase_date DATE;

      ALTER TABLE bus_routes
        ADD COLUMN IF NOT EXISTS driver_staff_id UUID REFERENCES staff_profiles(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS driver_auth_user_id TEXT,
        ADD COLUMN IF NOT EXISTS trip_status TEXT NOT NULL DEFAULT 'idle';
      CREATE INDEX IF NOT EXISTS bus_routes_driver_auth_idx ON bus_routes (driver_auth_user_id);

      CREATE TABLE IF NOT EXISTS staff_attendance (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        attendance_date DATE NOT NULL,
        check_in_time TEXT,
        check_out_time TEXT,
        working_hours DOUBLE PRECISION,
        status TEXT NOT NULL DEFAULT 'present',
        remarks TEXT,
        marked_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS staff_attendance_staff_date_uidx
        ON staff_attendance (staff_id, attendance_date);
      CREATE INDEX IF NOT EXISTS staff_attendance_date_status_idx
        ON staff_attendance (attendance_date, status);

      CREATE TABLE IF NOT EXISTS staff_salary_structures (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        basic_minor_units INTEGER NOT NULL DEFAULT 0 CHECK (basic_minor_units >= 0),
        hra_minor_units INTEGER NOT NULL DEFAULT 0 CHECK (hra_minor_units >= 0),
        allowances_minor_units INTEGER NOT NULL DEFAULT 0 CHECK (allowances_minor_units >= 0),
        pf_percentage DOUBLE PRECISION NOT NULL DEFAULT 12,
        esi_percentage DOUBLE PRECISION NOT NULL DEFAULT 0,
        tax_minor_units INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor_units >= 0),
        bank_account_number TEXT,
        bank_ifsc TEXT,
        pan_number TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS staff_salary_structures_staff_uidx
        ON staff_salary_structures (staff_id);

      CREATE TABLE IF NOT EXISTS school_holidays (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        holiday_date DATE NOT NULL,
        holiday_type TEXT NOT NULL DEFAULT 'public',
        description TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS school_holidays_date_idx ON school_holidays (holiday_date);

      CREATE TABLE IF NOT EXISTS custom_categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        domain TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS custom_categories_domain_name_uidx
        ON custom_categories (domain, name);
    `,
  },
  {
    version: 8,
    name: '0008_staff_documents_and_kyc',
    sql: `
      ALTER TABLE staff_profiles
        ADD COLUMN IF NOT EXISTS aadhaar_number TEXT,
        ADD COLUMN IF NOT EXISTS pan_number TEXT;

      CREATE TABLE IF NOT EXISTS staff_documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        document_type TEXT NOT NULL,
        title TEXT NOT NULL,
        file_name TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        bucket_name TEXT NOT NULL,
        object_key TEXT NOT NULL,
        document_number_masked TEXT,
        verification_status TEXT NOT NULL DEFAULT 'uploaded',
        remarks TEXT,
        uploaded_by_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS staff_documents_staff_created_idx
        ON staff_documents (staff_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS staff_documents_object_key_uidx
        ON staff_documents (object_key);
    `,
  },
  {
    version: 9,
    name: '0009_homework_review_workflow',
    sql: `
      ALTER TABLE homework_assignments
        ADD COLUMN IF NOT EXISTS max_marks INTEGER CHECK (max_marks > 0);

      ALTER TABLE homework_submissions
        ADD COLUMN IF NOT EXISTS attempt_number INTEGER NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS is_late BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS marks_obtained DOUBLE PRECISION CHECK (marks_obtained >= 0),
        ADD COLUMN IF NOT EXISTS reviewed_by_user_id TEXT;
      UPDATE homework_submissions SET is_late = TRUE WHERE status = 'late';

      CREATE TABLE IF NOT EXISTS homework_submission_versions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        submission_id UUID NOT NULL REFERENCES homework_submissions(id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL,
        status TEXT NOT NULL,
        is_late BOOLEAN NOT NULL,
        submission_text TEXT,
        attachment_url TEXT,
        submitted_at TIMESTAMPTZ NOT NULL,
        teacher_feedback TEXT,
        reviewed_at TIMESTAMPTZ,
        reviewed_by_user_id TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS homework_submission_versions_attempt_uidx
        ON homework_submission_versions (submission_id, attempt_number);

      CREATE TABLE IF NOT EXISTS homework_submission_files (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        submission_id UUID NOT NULL REFERENCES homework_submissions(id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        file_name TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        bucket_name TEXT NOT NULL,
        object_key TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS homework_submission_files_attempt_idx
        ON homework_submission_files (submission_id, attempt_number);
    `,
  },
  {
    version: 10,
    name: '0010_exam_sections_and_marks_publishing',
    sql: `
      ALTER TABLE exams
        ADD COLUMN IF NOT EXISTS marks_published_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS marks_published_by_user_id TEXT;

      -- Marks saved before drafts existed are already visible to families, so keep them visible.
      UPDATE exams SET marks_published_at = saved.last_saved_at
        FROM (SELECT exam_id, MAX(updated_at) AS last_saved_at FROM exam_marks GROUP BY exam_id) saved
        WHERE saved.exam_id = exams.id AND exams.marks_published_at IS NULL;

      UPDATE exam_marks SET bucket = CASE
        WHEN is_absent THEN 'absent'
        WHEN percentage < 40 THEN 'weak'
        WHEN percentage < 66 THEN 'average'
        WHEN percentage < 86 THEN 'good'
        ELSE 'high'
      END;

      CREATE TABLE IF NOT EXISTS exam_sections (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        label TEXT NOT NULL,
        marks_per_question DOUBLE PRECISION NOT NULL CHECK (marks_per_question > 0),
        question_count INTEGER NOT NULL CHECK (question_count > 0)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS exam_sections_exam_position_uidx
        ON exam_sections (exam_id, position);

      CREATE TABLE IF NOT EXISTS exam_section_marks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        exam_mark_id UUID NOT NULL REFERENCES exam_marks(id) ON DELETE CASCADE,
        section_id UUID NOT NULL REFERENCES exam_sections(id) ON DELETE CASCADE,
        marks_obtained DOUBLE PRECISION NOT NULL CHECK (marks_obtained >= 0)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS exam_section_marks_mark_section_uidx
        ON exam_section_marks (exam_mark_id, section_id);
      CREATE INDEX IF NOT EXISTS exam_section_marks_section_idx
        ON exam_section_marks (section_id);
    `,
  },
  {
    version: 11,
    name: '0011_student_subject_goals',
    sql: `
      CREATE TABLE IF NOT EXISTS student_subject_goals (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
        target_percentage INTEGER NOT NULL CHECK (target_percentage BETWEEN 0 AND 100),
        set_by_auth_user_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS student_subject_goals_uidx
        ON student_subject_goals (student_id, subject_id, academic_year_id);
    `,
  },
  {
    version: 12,
    name: '0012_adaptive_doubt_chatbot',
    sql: `
      CREATE TABLE IF NOT EXISTS knowledge_documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        class_id UUID REFERENCES classes(id) ON DELETE CASCADE,
        chapter TEXT NOT NULL,
        doc_type TEXT NOT NULL CHECK (doc_type IN ('teacher_notes','qa_bank','marking_scheme','syllabus_reference')),
        title TEXT NOT NULL,
        body_text TEXT NOT NULL,
        source_file_name TEXT,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
        chunk_count INTEGER NOT NULL DEFAULT 0,
        embedding_model TEXT,
        uploaded_by_auth_user_id TEXT NOT NULL,
        published_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS knowledge_documents_subject_idx
        ON knowledge_documents (subject_id, chapter, status);

      CREATE TABLE IF NOT EXISTS knowledge_chunks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id UUID NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        embedding DOUBLE PRECISION[] NOT NULL,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        class_id UUID REFERENCES classes(id) ON DELETE CASCADE,
        chapter TEXT NOT NULL,
        doc_type TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS knowledge_chunks_scope_idx
        ON knowledge_chunks (subject_id, doc_type, chapter);

      CREATE TABLE IF NOT EXISTS ai_chat_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (student_id, subject_id)
      );

      CREATE TABLE IF NOT EXISTS ai_chat_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id UUID NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL,
        band TEXT,
        mode TEXT,
        chapter TEXT,
        sources JSONB,
        question_message_id UUID REFERENCES ai_chat_messages(id) ON DELETE SET NULL,
        escalated_ticket_id UUID REFERENCES doubt_tickets(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX IF NOT EXISTS ai_chat_messages_session_idx
        ON ai_chat_messages (session_id, created_at);

      CREATE TABLE IF NOT EXISTS ai_doubt_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        chapter TEXT NOT NULL,
        band TEXT NOT NULL,
        mode TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS ai_doubt_logs_subject_idx
        ON ai_doubt_logs (subject_id, chapter, created_at);
    `,
  },
  {
    version: 13,
    name: '0013_ai_usage_controls',
    sql: `
      CREATE TABLE IF NOT EXISTS ai_usage_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        feature TEXT NOT NULL CHECK (feature IN ('chat','embed','pdf')),
        model TEXT NOT NULL,
        student_id UUID REFERENCES students(id) ON DELETE SET NULL,
        class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        subject_id UUID REFERENCES subjects(id) ON DELETE SET NULL,
        actor_auth_user_id TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        credits INTEGER NOT NULL DEFAULT 0,
        cost_inr NUMERIC(14,6) NOT NULL DEFAULT 0,
        estimated BOOLEAN NOT NULL DEFAULT false
      );
      CREATE INDEX IF NOT EXISTS ai_usage_events_class_idx ON ai_usage_events (class_id, created_at);
      CREATE INDEX IF NOT EXISTS ai_usage_events_student_idx ON ai_usage_events (student_id, subject_id, created_at);
      CREATE TABLE IF NOT EXISTS ai_class_controls (
        class_id UUID PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
        ai_enabled BOOLEAN NOT NULL,
        updated_by_auth_user_id TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS ai_student_controls (
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        ai_enabled BOOLEAN NOT NULL,
        updated_by_auth_user_id TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (student_id, subject_id)
      );
      CREATE TABLE IF NOT EXISTS ai_control_audit (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        actor_auth_user_id TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('class','student')),
        class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        student_id UUID REFERENCES students(id) ON DELETE SET NULL,
        subject_id UUID REFERENCES subjects(id) ON DELETE SET NULL,
        ai_enabled BOOLEAN NOT NULL,
        reason TEXT
      );
    `,
  },
  {
    version: 14,
    name: '0014_bell_schedules_and_timetable_clash_rules',
    sql: `
      -- Schools can be migrated at the same time, and the extension is shared by the whole database.
      SELECT pg_advisory_xact_lock(hashtext('btree_gist'));
      CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

      CREATE TABLE bell_schedules (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        working_days SMALLINT[] NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX bell_schedules_name_uidx ON bell_schedules (lower(name));

      -- period_number is NULL for breaks, lunch and assembly.
      CREATE TABLE bell_periods (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        schedule_id UUID NOT NULL REFERENCES bell_schedules(id) ON DELETE CASCADE,
        period_number SMALLINT,
        label TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        CHECK (end_time > start_time)
      );
      CREATE UNIQUE INDEX bell_periods_number_uidx ON bell_periods (schedule_id, period_number);

      ALTER TABLE classes ADD COLUMN bell_schedule_id UUID REFERENCES bell_schedules(id);
      ALTER TABLE subject_teacher_assignments
        ADD COLUMN weekly_periods SMALLINT CHECK (weekly_periods BETWEEN 1 AND 72);

      CREATE TABLE rooms (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX rooms_name_lower_uidx ON rooms (lower(name));

      -- "Room 101" and "room 101 " become one room.
      UPDATE timetable_slots SET room_number = NULLIF(btrim(room_number), '');
      INSERT INTO rooms (name)
        SELECT min(room_number) FROM timetable_slots WHERE room_number IS NOT NULL GROUP BY lower(room_number);
      UPDATE timetable_slots s SET room_number = r.name FROM rooms r WHERE lower(s.room_number) = lower(r.name);
      ALTER TABLE timetable_slots ADD CONSTRAINT timetable_slots_room_fk
        FOREIGN KEY (room_number) REFERENCES rooms(name) ON UPDATE CASCADE;

      ALTER TABLE timetable_slots ADD COLUMN academic_year_id UUID REFERENCES academic_years(id) ON DELETE CASCADE;
      UPDATE timetable_slots s SET academic_year_id = c.academic_year_id FROM classes c WHERE c.id = s.class_id;
      ALTER TABLE timetable_slots ALTER COLUMN academic_year_id SET NOT NULL;

      -- Clashes saved before this version are kept and listed for the school to fix.
      -- Every later save must pass the clash rules below.
      ALTER TABLE timetable_slots ADD COLUMN legacy_clash BOOLEAN NOT NULL DEFAULT FALSE;
      UPDATE timetable_slots a SET legacy_clash = TRUE
      WHERE a.start_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        OR a.end_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        OR a.end_time <= a.start_time
        OR EXISTS (
          SELECT 1 FROM timetable_slots b
          WHERE b.id <> a.id
            AND b.academic_year_id = a.academic_year_id
            AND b.day_of_week = a.day_of_week
            AND b.start_time < a.end_time
            AND a.start_time < b.end_time
            AND (b.class_id = a.class_id OR b.staff_id = a.staff_id OR b.room_number = a.room_number)
        );

      -- Times are compared, not period numbers, because shifts can overlap with different numbers.
      -- Deferrable, so moving a whole day's bells is checked once at the end.
      ALTER TABLE timetable_slots ADD CONSTRAINT timetable_class_clash EXCLUDE USING gist (
        class_id WITH =,
        day_of_week WITH =,
        int4range(
          split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int,
          split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
        ) WITH &&
      ) WHERE (NOT legacy_clash) DEFERRABLE INITIALLY IMMEDIATE;
      ALTER TABLE timetable_slots ADD CONSTRAINT timetable_teacher_clash EXCLUDE USING gist (
        academic_year_id WITH =,
        staff_id WITH =,
        day_of_week WITH =,
        int4range(
          split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int,
          split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
        ) WITH &&
      ) WHERE (NOT legacy_clash) DEFERRABLE INITIALLY IMMEDIATE;
      ALTER TABLE timetable_slots ADD CONSTRAINT timetable_room_clash EXCLUDE USING gist (
        academic_year_id WITH =,
        room_number WITH =,
        day_of_week WITH =,
        int4range(
          split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int,
          split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
        ) WITH &&
      ) WHERE (NOT legacy_clash AND room_number IS NOT NULL) DEFERRABLE INITIALLY IMMEDIATE;
    `,
  },
  {
    version: 15,
    name: '0015_timetable_draft',
    sql: `
      -- At most one row: the school's shared draft. No row means there are no unpublished changes.
      CREATE TABLE timetable_drafts (
        id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        started_by_auth_user_id TEXT NOT NULL
      );

      -- Same columns and clash rules as timetable_slots.
      CREATE TABLE timetable_draft_slots (
        LIKE timetable_slots INCLUDING DEFAULTS,
        PRIMARY KEY (id),
        FOREIGN KEY (academic_year_id) REFERENCES academic_years(id) ON DELETE CASCADE,
        FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
        FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
        FOREIGN KEY (staff_id) REFERENCES staff_profiles(id) ON DELETE CASCADE,
        FOREIGN KEY (room_number) REFERENCES rooms(name) ON UPDATE CASCADE,
        UNIQUE (class_id, day_of_week, period_number),
        CONSTRAINT timetable_draft_class_clash EXCLUDE USING gist (
          class_id WITH =,
          day_of_week WITH =,
          int4range(
            split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int,
            split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
          ) WITH &&
        ) WHERE (NOT legacy_clash) DEFERRABLE INITIALLY IMMEDIATE,
        CONSTRAINT timetable_draft_teacher_clash EXCLUDE USING gist (
          academic_year_id WITH =,
          staff_id WITH =,
          day_of_week WITH =,
          int4range(
            split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int,
            split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
          ) WITH &&
        ) WHERE (NOT legacy_clash) DEFERRABLE INITIALLY IMMEDIATE,
        CONSTRAINT timetable_draft_room_clash EXCLUDE USING gist (
          academic_year_id WITH =,
          room_number WITH =,
          day_of_week WITH =,
          int4range(
            split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int,
            split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
          ) WITH &&
        ) WHERE (NOT legacy_clash AND room_number IS NOT NULL) DEFERRABLE INITIALLY IMMEDIATE
      );
    `,
  },
  {
    version: 16,
    name: '0016_lesson_covers',
    sql: `
      -- Keyed by date, class and period, because publishing a timetable replaces the slot rows.
      CREATE TABLE lesson_covers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        cover_date DATE NOT NULL,
        class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        period_number SMALLINT NOT NULL,
        absent_staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        cover_staff_id UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
        assigned_by_auth_user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK (cover_staff_id <> absent_staff_id)
      );
      CREATE UNIQUE INDEX lesson_covers_lesson_uidx ON lesson_covers (cover_date, class_id, period_number);
      CREATE INDEX lesson_covers_staff_date_idx ON lesson_covers (cover_staff_id, cover_date);
    `,
  },
  {
    version: 17,
    name: '0017_ai_class_credit_limits',
    sql: `
      -- NULL means the class has no limit of its own and shares the school's credits.
      ALTER TABLE ai_class_controls ADD COLUMN credit_limit INTEGER CHECK (credit_limit > 0);
      ALTER TABLE ai_control_audit ADD COLUMN credit_limit INTEGER;
      ALTER TABLE ai_control_audit DROP CONSTRAINT IF EXISTS ai_control_audit_scope_check;
      ALTER TABLE ai_control_audit ADD CONSTRAINT ai_control_audit_scope_check
        CHECK (scope IN ('class','student','class_limit'));
    `,
  },
  {
    version: 18,
    name: '0018_ai_daily_question_limit',
    sql: `
      ALTER TABLE school_settings ADD COLUMN ai_daily_question_limit INTEGER NOT NULL DEFAULT 10
        CHECK (ai_daily_question_limit BETWEEN 1 AND 200);
      CREATE INDEX ai_doubt_logs_student_idx ON ai_doubt_logs (student_id, created_at);
    `,
  },
  {
    version: 19,
    name: '0019_ai_student_safeguards',
    sql: `
      -- One row per student with the latest answer. Every change is also written to tenant_audit_logs.
      CREATE TABLE ai_consents (
        student_id UUID PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
        granted BOOLEAN NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('parent','school')),
        guardian_name TEXT NOT NULL,
        recorded_by_auth_user_id TEXT NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        -- When the student confirmed that they are talking to an AI.
        student_notice_at TIMESTAMPTZ
      );
      -- The text is copied, so staff can still follow up after the chat itself is deleted.
      CREATE TABLE ai_safety_flags (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
        subject_id UUID REFERENCES subjects(id) ON DELETE SET NULL,
        message_id UUID REFERENCES ai_chat_messages(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('alert','report')),
        category TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT,
        student_note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        reviewed_at TIMESTAMPTZ,
        reviewed_by_auth_user_id TEXT,
        review_note TEXT
      );
      CREATE INDEX ai_safety_flags_open_idx ON ai_safety_flags (created_at) WHERE reviewed_at IS NULL;
      CREATE INDEX ai_safety_flags_class_idx ON ai_safety_flags (class_id, created_at);
      CREATE UNIQUE INDEX ai_safety_flags_report_uidx ON ai_safety_flags (message_id) WHERE kind = 'report';
    `,
  },
];

export interface ProvisionTenantInput {
  schemaName: string;
  schoolName: string;
  contactEmail?: string;
  academicYearCurrent?: string;
}

export interface MigrationResult {
  schemaName: string;
  appliedVersions: number[];
}

/**
 * Creates an isolated PostgreSQL schema for a newly onboarded school,
 * runs all tenant migrations, and seeds its initial `school_settings` record.
 */
export async function provisionTenantSchema(
  input: ProvisionTenantInput,
): Promise<MigrationResult> {
  const quotedSchema = quoteIdent(input.schemaName);
  const client = await getDirectPool().connect();

  try {
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quotedSchema}`);
    await client.query(`SET LOCAL search_path TO ${quotedSchema}`);

    const appliedVersions = await applyPendingMigrations(client);

    // Seed initial school_settings row idempotently
    const existing = await client.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM school_settings',
    );
    if (Number(existing.rows[0]?.count ?? 0) === 0) {
      await client.query(
        `INSERT INTO school_settings (school_name, contact_email, academic_year_current)
         VALUES ($1, $2, $3)`,
        [
          input.schoolName,
          input.contactEmail ?? null,
          input.academicYearCurrent ?? '2026-2027',
        ],
      );
    }

    await client.query('COMMIT');
    logger.info(
      { schemaName: input.schemaName, appliedVersions },
      'Provisioned isolated tenant schema',
    );

    return { schemaName: input.schemaName, appliedVersions };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors
    }
    logger.error({ err, schemaName: input.schemaName }, 'Failed to provision tenant schema');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Applies any pending migrations to an existing school's isolated schema.
 */
export async function runTenantMigrations(schemaName: string): Promise<MigrationResult> {
  const quotedSchema = quoteIdent(schemaName);
  const client = await getDirectPool().connect();

  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO ${quotedSchema}`);

    const appliedVersions = await applyPendingMigrations(client);

    await client.query('COMMIT');
    return { schemaName, appliedVersions };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Permanently drops an isolated tenant PostgreSQL schema when Super Admin deletes a school.
 * Strict regex validation via `quoteIdent` ensures `public` / `saas_core` can never be touched.
 */
export async function dropTenantSchema(schemaName: string): Promise<void> {
  const quotedSchema = quoteIdent(schemaName);
  const client = await getDirectPool().connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${quotedSchema} CASCADE`);
    logger.info({ schemaName }, 'Dropped isolated tenant schema');
  } finally {
    client.release();
  }
}

async function applyPendingMigrations(
  client: import('pg').PoolClient,
): Promise<number[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _tenant_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRes = await client.query<{ version: number }>(
    'SELECT version FROM _tenant_migrations ORDER BY version ASC',
  );
  const appliedSet = new Set(appliedRes.rows.map((r) => r.version));

  const newlyApplied: number[] = [];
  for (const migration of TENANT_MIGRATIONS) {
    if (appliedSet.has(migration.version)) {
      continue;
    }
    await client.query(migration.sql);
    await client.query(
      'INSERT INTO _tenant_migrations (version, name) VALUES ($1, $2)',
      [migration.version, migration.name],
    );
    newlyApplied.push(migration.version);
  }

  return newlyApplied;
}
