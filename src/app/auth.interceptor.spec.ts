import { TestBed } from '@angular/core/testing';
import {
  HttpClient,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { of, throwError } from 'rxjs';
import { authInterceptor } from './auth.interceptor';
import { SessionRenewalService } from './tools/server-storage/services/session-renewal.service';

describe('authInterceptor', () => {
  let http: HttpClient;
  let httpTesting: HttpTestingController;
  let sessionRenewal: jasmine.SpyObj<SessionRenewalService>;

  beforeEach(() => {
    sessionRenewal = jasmine.createSpyObj(SessionRenewalService.name, [
      'renew',
    ]);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: SessionRenewalService, useValue: sessionRenewal },
      ],
    });
    http = TestBed.inject(HttpClient);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpTesting.verify());

  it('passes successful responses through without renewing', () => {
    let result: unknown;
    http.get('/api/diagrams').subscribe((r) => (result = r));

    httpTesting.expectOne('/api/diagrams').flush([{ id: 'a' }]);

    expect(result).toEqual([{ id: 'a' }]);
    expect(sessionRenewal.renew).not.toHaveBeenCalled();
  });

  it('renews the session on a 401 and retries the request', () => {
    sessionRenewal.renew.and.returnValue(of(undefined));
    let result: unknown;
    http.post('/api/diagrams', { name: 'x' }).subscribe((r) => (result = r));

    httpTesting
      .expectOne('/api/diagrams')
      .flush(null, { status: 401, statusText: 'Unauthorized' });
    expect(sessionRenewal.renew).toHaveBeenCalledTimes(1);

    const retry = httpTesting.expectOne('/api/diagrams');
    expect(retry.request.body).toEqual({ name: 'x' });
    retry.flush({ id: 'new-id' });

    expect(result).toEqual({ id: 'new-id' });
  });

  it('passes the error on when the retry is also a 401 (no loop)', () => {
    sessionRenewal.renew.and.returnValue(of(undefined));
    let status: number | undefined;
    http.get('/api/diagrams').subscribe({ error: (e) => (status = e.status) });

    httpTesting
      .expectOne('/api/diagrams')
      .flush(null, { status: 401, statusText: 'Unauthorized' });
    httpTesting
      .expectOne('/api/diagrams')
      .flush(null, { status: 401, statusText: 'Unauthorized' });

    expect(status).toBe(401);
    expect(sessionRenewal.renew).toHaveBeenCalledTimes(1);
  });

  it('passes the error on when the user cancels signing in', () => {
    sessionRenewal.renew.and.returnValue(
      throwError(() => new Error('Sign-in cancelled')),
    );
    let status: number | undefined;
    http.get('/api/diagrams').subscribe({ error: (e) => (status = e.status) });

    httpTesting
      .expectOne('/api/diagrams')
      .flush(null, { status: 401, statusText: 'Unauthorized' });

    expect(status).toBe(401);
  });

  it('renews when our API fails with status 0 (Access redirected to its login page)', () => {
    sessionRenewal.renew.and.returnValue(of(undefined));
    let result: unknown;
    http.get('/api/diagrams').subscribe((r) => (result = r));

    httpTesting.expectOne('/api/diagrams').error(new ProgressEvent('error'));
    expect(sessionRenewal.renew).toHaveBeenCalledTimes(1);
    httpTesting.expectOne('/api/diagrams').flush([]);

    expect(result).toEqual([]);
  });

  it('does not renew on status 0 from another site', () => {
    let status: number | undefined;
    http
      .get('https://cdnjs.cloudflare.com/x.js')
      .subscribe({ error: (e) => (status = e.status) });

    httpTesting
      .expectOne('https://cdnjs.cloudflare.com/x.js')
      .error(new ProgressEvent('error'));

    expect(status).toBe(0);
    expect(sessionRenewal.renew).not.toHaveBeenCalled();
  });

  it('does not renew on other errors', () => {
    let status: number | undefined;
    http.get('/api/diagrams').subscribe({ error: (e) => (status = e.status) });

    httpTesting
      .expectOne('/api/diagrams')
      .flush(null, { status: 500, statusText: 'Server Error' });

    expect(status).toBe(500);
    expect(sessionRenewal.renew).not.toHaveBeenCalled();
  });
});
