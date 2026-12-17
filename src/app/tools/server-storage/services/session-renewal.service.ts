import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { finalize, Observable, share } from 'rxjs';
import { SessionExpiredDialogComponent } from '../presentation/session-expired-dialog/session-expired-dialog.component';

const POPUP_POLL_MS = 500;

/**
 * Renews an expired sign-in without leaving the page: asks the user to sign
 * in again in a popup and emits once that popup has closed. Requests that
 * fail at the same time share one renewal, so the user is asked only once.
 */
@Injectable({
  providedIn: 'root',
})
export class SessionRenewalService {
  private readonly dialog = inject(MatDialog);
  private renewal$: Observable<void> | null = null;

  renew(): Observable<void> {
    if (!this.renewal$) {
      this.renewal$ = this.askUserToSignIn().pipe(
        finalize(() => (this.renewal$ = null)),
        share(),
      );
    }
    return this.renewal$;
  }

  private askUserToSignIn(): Observable<void> {
    return new Observable<void>((subscriber) => {
      let timer: ReturnType<typeof setInterval> | undefined;
      const dialogRef = this.dialog.open<
        SessionExpiredDialogComponent,
        void,
        Window | null | undefined
      >(SessionExpiredDialogComponent, { width: '450px' });

      const subscription = dialogRef.afterClosed().subscribe((popup) => {
        if (!popup) {
          subscriber.error(new Error('Sign-in cancelled or popup blocked'));
          return;
        }
        timer = setInterval(() => {
          if (popup.closed) {
            clearInterval(timer);
            subscriber.next();
            subscriber.complete();
          }
        }, POPUP_POLL_MS);
      });

      return () => {
        subscription.unsubscribe();
        clearInterval(timer);
      };
    });
  }
}
