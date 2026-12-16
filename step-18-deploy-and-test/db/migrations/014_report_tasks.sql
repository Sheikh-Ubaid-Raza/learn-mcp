-- Existing report rows and Step 13 writes keep their previous defaults.
ALTER TABLE sales_reports
  ADD COLUMN IF NOT EXISTS task_first_year INTEGER
    CHECK (task_first_year BETWEEN 2000 AND report_year),
  ADD COLUMN IF NOT EXISTS task_order_count INTEGER
    CHECK (task_order_count >= 0),
  ADD COLUMN IF NOT EXISTS task_confirmation BOOLEAN;
