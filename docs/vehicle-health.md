# Service predictions and vehicle health

Open **Maintenance** and expand **When to plan service**. Select a task to review its schedule. The estimate never edits a deadline, sends a reminder, or changes the health score.

The earliest applicable date wins. Check-in compares the scheduled date, the projected date for the scheduled odometer target, and estimates from previous completions. An overdue schedule or a past estimate prompts review now. Follow the vehicle manufacturer's service schedule.

## What counts as evidence

- Complete the same service task at least three times on distinct dates. Check-in uses up to the last seven dates linked by task ID. Unlinked records, repairs and documents do not enter the sample. Duplicate entries on the same day count once at the highest recorded mileage.
- The typical interval is the median of consecutive gaps, rounded to whole days or kilometers. The next target adds that interval to the last recorded service. A newer manual completion suspends the history estimate until the linked records catch up. Missing or decreasing service mileage prevents a distance estimate while preserving the calendar estimate.
- Mileage estimates use the change between the earliest and latest daily maximum readings in the last 90 days. They require growth, no rollback, at least 14 days between readings and a latest reading less than 30 days old. The calculation starts on the date of the last reading and rounds up to whole days. Check-in skips projections more than 366 days beyond that reading.
- For example, three services at 4,000, 7,000 and 10,000 km suggest 13,000 km. At 12,000 km with 2,000 km driven over 20 days, that target is about ten days from the last reading. A scheduled date five days away takes priority.

## Understand the score

Expand **Vehicle health** to see the calculation. Scheduled service and open issues determine the score. Documents and predictions are excluded. A mileage schedule requires a positive odometer reading less than 30 days old. A car without scheduled work has no score.

The starting score is 100, with a minimum of zero. An overdue task deducts 20 points and a task due soon deducts 5. High, medium and low priority issues deduct 35, 15 and 5 points respectively. For a task with linked issues, only the larger of the task deduction and the combined issue deductions applies.

Each row previews resolving that record alone while everything else stays unchanged. An overdue task linked to one medium issue costs 20 points in total. Closing the issue alone leaves that overdue task, so the score stays the same. Completing only the task leaves the 15-point issue, so the score improves by five points. Changes from separate previews cannot be added together.

The score reflects available records. It cannot determine roadworthiness or predict a mechanical failure.
