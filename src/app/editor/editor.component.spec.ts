import { TestBed } from '@angular/core/testing';
import { MockComponent, MockDirective, MockProviders } from 'ng-mocks';
import { MatSnackBar } from '@angular/material/snack-bar';
import { EditorComponent } from './editor.component';
import { SettingsService } from '../workbench/services/settings/settings.service';
import { TitleService } from '../tools/title/services/title.service';
import { ExportService } from '../tools/export/services/export.service';
import { ReplayService } from '../tools/replay/services/replay.service';
import { AutosaveService } from '../tools/autosave/services/autosave.service';
import { ModelerService } from '../tools/modeler/services/modeler.service';
import { DirtyFlagService } from '../domain/services/dirty-flag.service';
import { ServerStorageService } from '../tools/server-storage/services/server-storage.service';
import { ImportDomainStoryService } from '../tools/import/services/import-domain-story.service';
import { CurrentDiagramService } from '../tools/server-storage/services/current-diagram.service';
import { HeaderComponent } from '../workbench/presentation/header/header/header.component';
import { SettingsComponent } from '../workbench/presentation/settings/settings.component';
import { DragDirective } from '../tools/import/directive/dragDrop.directive';
import { PresentationRebuildService } from '../workbench/services/presentation-rebuild/presentation-rebuild.service';
import { Router } from '@angular/router';

// Opening the editor brings back the last local draft (EGON-38), except
// when the index page sent the user here to start a new diagram.
describe('EditorComponent', () => {
  let autosaveService: jasmine.SpyObj<AutosaveService>;
  let rebuildService: jasmine.SpyObj<PresentationRebuildService>;
  let router: jasmine.SpyObj<Router>;

  beforeEach(async () => {
    autosaveService = jasmine.createSpyObj('autosaveService', [
      'loadLatestDraft',
    ]);
    rebuildService = jasmine.createSpyObj('rebuildService', ['rebuild']);
    rebuildService.rebuild.and.resolveTo({
      rebuilt: 1,
      unreadable: [],
      failed: [],
    });
    router = jasmine.createSpyObj('router', ['navigate']);
    await TestBed.configureTestingModule({
      imports: [EditorComponent],
      providers: [
        MockProviders(
          SettingsService,
          TitleService,
          ExportService,
          ReplayService,
          ModelerService,
          DirtyFlagService,
          ServerStorageService,
          ImportDomainStoryService,
          CurrentDiagramService,
          MatSnackBar,
        ),
        { provide: AutosaveService, useValue: autosaveService },
        { provide: PresentationRebuildService, useValue: rebuildService },
        { provide: Router, useValue: router },
      ],
    })
      .overrideComponent(EditorComponent, {
        remove: {
          imports: [HeaderComponent, SettingsComponent, DragDirective],
        },
        add: {
          imports: [
            MockComponent(HeaderComponent),
            MockComponent(SettingsComponent),
            MockDirective(DragDirective),
          ],
        },
      })
      .compileComponents();
  });

  // The index page passes { newDiagram: true } in the navigation state.
  afterEach(() => history.replaceState(null, ''));

  it('loads the latest draft when the editor opens', () => {
    const fixture = TestBed.createComponent(EditorComponent);
    fixture.detectChanges();
    expect(autosaveService.loadLatestDraft).toHaveBeenCalled();
  });

  it('does not load a draft when starting a new diagram', () => {
    history.replaceState({ newDiagram: true }, '');
    const fixture = TestBed.createComponent(EditorComponent);
    fixture.detectChanges();
    expect(autosaveService.loadLatestDraft).not.toHaveBeenCalled();
  });

  // The index page's "Build missing presentations" button sends the
  // diagrams that have none in the navigation state.
  it('builds missing presentations instead of loading a draft', async () => {
    const entry = { id: 'a', name: 'Alpha', savedAt: '' };
    history.replaceState({ rebuildPresentations: [entry] }, '');
    const fixture = TestBed.createComponent(EditorComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(autosaveService.loadLatestDraft).not.toHaveBeenCalled();
    expect(rebuildService.rebuild).toHaveBeenCalledWith(
      [entry],
      jasmine.any(Function),
    );
    expect(router.navigate).toHaveBeenCalledWith(['/']);
  });

  it('goes back to the list if the rebuild fails outright', async () => {
    rebuildService.rebuild.and.rejectWith(new Error('broken'));
    history.replaceState({ rebuildPresentations: [{ id: 'a' }] }, '');
    const fixture = TestBed.createComponent(EditorComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(router.navigate).toHaveBeenCalledWith(['/']);
    expect(fixture.componentInstance.rebuildProgress()).toBeNull();
  });

  // Back to /editor, or a reload, must not start the rebuild again.
  it('clears the rebuild request from the history entry', () => {
    history.replaceState(
      { navigationId: 3, rebuildPresentations: [{ id: 'a' }] },
      '',
    );
    const fixture = TestBed.createComponent(EditorComponent);
    fixture.detectChanges();
    expect(history.state.rebuildPresentations).toBeUndefined();
    expect(history.state.navigationId).toBe(3);
  });
});
