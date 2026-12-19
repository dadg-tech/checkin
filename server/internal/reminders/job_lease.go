package reminders

import (
	"context"
	"errors"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// checkClaimedJob owns just one car. Stop and join the heartbeat before
// publishing the plan so it cannot race a successful finish.
func (s *Service) checkClaimedJob(parent context.Context, hours Hours, job store.ReminderJob) (result domain.ReminderCheckResult, err error) {
	finished := false
	defer func() {
		if !finished {
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(parent), 5*time.Second)
			defer cancel()
			err = errors.Join(err, s.store.ReleaseReminderJob(cleanup, job))
		}
	}()

	// Bound renewals even for direct CheckDue callers without a deadline.
	ctx, cancel := context.WithTimeout(parent, 10*time.Minute)
	defer cancel()
	stop := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		err := s.renewJob(ctx, job, stop)
		if err != nil {
			cancel()
		}
		done <- err
	}()
	result, next, err := s.checkJob(ctx, hours, job, true)
	close(stop)
	err = errors.Join(err, <-done, ctx.Err())
	if err == nil && next != nil && hours.wait(s.clock()) == 0 {
		err = s.store.FinishReminderJob(ctx, job, *next)
		finished = err == nil
	}
	return result, err
}

func (s *Service) renewJob(ctx context.Context, job store.ReminderJob, stop <-chan struct{}) error {
	ticker := time.NewTicker(store.ReminderJobLease / 3)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			renew, cancel := context.WithTimeout(ctx, store.ReminderJobLease/3)
			err := s.store.RenewReminderJob(renew, job)
			cancel()
			if err != nil {
				return err
			}
		}
	}
}
