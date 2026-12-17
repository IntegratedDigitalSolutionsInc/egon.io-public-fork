import { Component, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
} from '@angular/material/dialog';

/** Opened in the popup; after sign-in, index.html closes it again. */
export const SESSION_RENEWAL_URL = '/?session-renewed';

/**
 * Asks the user to sign in again after their session expired. Closes with
 * the sign-in popup window, or with undefined if the user cancels.
 */
@Component({
  selector: 'app-session-expired-dialog',
  standalone: true,
  imports: [MatButton, MatDialogActions, MatDialogContent],
  template: `
    <mat-dialog-content>
      <h2>Your sign-in has expired</h2>
      <p>
        Sign in again in the window that opens. Your diagram stays open here,
        and the action you were doing will continue afterwards.
      </p>
    </mat-dialog-content>
    <mat-dialog-actions>
      <button mat-flat-button (click)="cancel()">Cancel</button>
      <button mat-flat-button color="primary" (click)="signIn()">
        Sign in
      </button>
    </mat-dialog-actions>
  `,
})
export class SessionExpiredDialogComponent {
  private readonly dialogRef = inject(
    MatDialogRef<SessionExpiredDialogComponent, Window | null | undefined>,
  );

  signIn(): void {
    // window.open must run inside the click handler, or the browser
    // blocks the popup.
    const popup = window.open(
      SESSION_RENEWAL_URL,
      'egon-sign-in',
      'width=500,height=650',
    );
    this.dialogRef.close(popup);
  }

  cancel(): void {
    this.dialogRef.close(undefined);
  }
}
