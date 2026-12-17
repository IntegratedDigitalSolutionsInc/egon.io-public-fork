import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Subject } from 'rxjs';
import { SessionRenewalService } from './session-renewal.service';

describe('SessionRenewalService', () => {
  let service: SessionRenewalService;
  let dialog: jasmine.SpyObj<MatDialog>;
  let dialogClosed: Subject<Window | null | undefined>;

  beforeEach(() => {
    dialogClosed = new Subject();
    dialog = jasmine.createSpyObj(MatDialog.name, ['open']);
    dialog.open.and.returnValue({
      afterClosed: () => dialogClosed.asObservable(),
    } as never);
    TestBed.configureTestingModule({
      providers: [{ provide: MatDialog, useValue: dialog }],
    });
    service = TestBed.inject(SessionRenewalService);
    jasmine.clock().install();
  });

  afterEach(() => jasmine.clock().uninstall());

  it('emits once the sign-in popup has closed', () => {
    const popup = { closed: false } as Window;
    let done = false;
    service.renew().subscribe(() => (done = true));

    dialogClosed.next(popup);
    dialogClosed.complete();
    jasmine.clock().tick(1000);
    expect(done).toBeFalse();

    (popup as { closed: boolean }).closed = true;
    jasmine.clock().tick(500);
    expect(done).toBeTrue();
  });

  it('shows one dialog for several requests that fail at once', () => {
    const popup = { closed: true } as Window;
    let count = 0;
    service.renew().subscribe(() => count++);
    service.renew().subscribe(() => count++);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    dialogClosed.next(popup);
    dialogClosed.complete();
    jasmine.clock().tick(500);
    expect(count).toBe(2);
  });

  it('errors when the user cancels', () => {
    let failed = false;
    service.renew().subscribe({ error: () => (failed = true) });

    dialogClosed.next(undefined);
    dialogClosed.complete();

    expect(failed).toBeTrue();
  });

  it('asks again on a later expiry', () => {
    service.renew().subscribe();
    dialogClosed.next({ closed: true } as Window);
    dialogClosed.complete();
    jasmine.clock().tick(500);

    dialogClosed = new Subject();
    service.renew().subscribe();
    expect(dialog.open).toHaveBeenCalledTimes(2);
  });
});
