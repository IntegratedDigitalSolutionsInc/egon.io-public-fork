import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, switchMap, throwError } from 'rxjs';
import { SessionRenewalService } from './tools/server-storage/services/session-renewal.service';

/**
 * A 401 means the sign-in session has expired. Instead of reloading the page
 * (which threw away unsaved work, PLRS-61), ask the user to sign in again in
 * a popup and retry the request once. If that fails too, the error goes on to
 * the caller as before.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const sessionRenewal = inject(SessionRenewalService);
  return next(req).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401) {
        return throwError(() => error);
      }
      return sessionRenewal.renew().pipe(
        catchError(() => throwError(() => error)),
        switchMap(() => next(req)),
      );
    }),
  );
};
