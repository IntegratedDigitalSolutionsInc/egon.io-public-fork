import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TitleService } from '../../../../tools/title/services/title.service';
import { MockService } from 'ng-mocks';
import { ReplayService } from '../../../../tools/replay/services/replay.service';
import { ImportDomainStoryService } from '../../../../tools/import/services/import-domain-story.service';
import { ExportService } from '../../../../tools/export/services/export.service';
import { ModelerService } from '../../../../tools/modeler/services/modeler.service';
import { ElementRegistryService } from '../../../../domain/services/element-registry.service';
import { SettingsService } from '../../../services/settings/settings.service';
import { HeaderComponent } from './header.component';
import { ServerStorageService } from '../../../../tools/server-storage/services/server-storage.service';
import { CurrentDiagramService } from '../../../../tools/server-storage/services/current-diagram.service';
import { HtmlPresentationService } from '../../../../tools/export/services/html-presentation.service';
import { AutosaveService } from '../../../../tools/autosave/services/autosave.service';

// One request per save, answered by the test when it chooses.
interface PendingSave {
  diagramId?: string;
  response: Subject<{ id: string }>;
}

// Remembers the current diagram in memory instead of localStorage.
class FakeCurrentDiagramService {
  currentDiagramId: string | null = null;
  setCurrentDiagram(id: string): void {
    this.currentDiagramId = id;
  }
  clearCurrentDiagram(): void {
    this.currentDiagramId = null;
  }
}

// Lets the HTML presentation (a promise) finish before checking.
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('HeaderComponent', () => {
  let component: HeaderComponent;
  let fixture: ComponentFixture<HeaderComponent>;
  let saves: PendingSave[];
  let currentDiagram: FakeCurrentDiagramService;
  let autosave: jasmine.SpyObj<AutosaveService>;

  beforeEach(async () => {
    saves = [];
    currentDiagram = new FakeCurrentDiagramService();
    autosave = jasmine.createSpyObj<AutosaveService>('AutosaveService', [
      'saveDraftNow',
    ]);
    const serverStorage = {
      saveDiagram: (
        _name: string,
        _content: unknown,
        options?: { diagramId?: string },
      ) => {
        const response = new Subject<{ id: string }>();
        saves.push({ diagramId: options?.diagramId, response });
        return response.asObservable();
      },
    };

    await TestBed.configureTestingModule({
      imports: [HeaderComponent],

      providers: [
        {
          provide: TitleService,
        },
        {
          provide: ReplayService,
          useValue: MockService(ReplayService),
        },
        {
          provide: ImportDomainStoryService,
          useValue: MockService(ImportDomainStoryService),
        },
        {
          provide: ExportService,
          useValue: MockService(ExportService),
        },
        {
          provide: ModelerService,
          useValue: MockService(ModelerService),
        },
        {
          provide: ElementRegistryService,
          useValue: MockService(ElementRegistryService),
        },
        {
          provide: SettingsService,
          useValue: MockService(SettingsService),
        },
        { provide: ServerStorageService, useValue: serverStorage },
        { provide: CurrentDiagramService, useValue: currentDiagram },
        {
          provide: HtmlPresentationService,
          useValue: { generateHtmlString: async () => '<html></html>' },
        },
        { provide: AutosaveService, useValue: autosave },
        { provide: MatSnackBar, useValue: MockService(MatSnackBar) },
      ],
    }).compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(HeaderComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('saving to the server', () => {
    const answer = (save: PendingSave, id: string) => {
      save.response.next({ id });
      save.response.complete();
    };

    it('sends one save per click when saves do not overlap', async () => {
      component.onSaveToServer();
      await settle();
      answer(saves[0], 'id-1');

      component.onSaveToServer();
      await settle();

      expect(saves.length).toBe(2);
      expect(saves[1].diagramId).toBe('id-1');
    });

    // Overlapping saves could land out of order (an older copy saved last)
    // and, for a new diagram, create it twice.
    it('waits for the save in progress, then saves once more', async () => {
      component.onSaveToServer();
      await settle();
      component.onSaveToServer();
      component.onSaveToServer();
      await settle();

      expect(saves.length).toBe(1); // nothing sent while one is in progress
      expect(saves[0].diagramId).toBeUndefined(); // a new diagram

      answer(saves[0], 'new-id');
      await settle();

      expect(saves.length).toBe(2); // the two extra clicks: one more save
      expect(saves[1].diagramId).toBe('new-id'); // the same diagram, not a copy
    });

    it('still saves again after a failed save', async () => {
      component.onSaveToServer();
      await settle();
      component.onSaveToServer();

      saves[0].response.error(new Error('409'));
      await settle();

      expect(saves.length).toBe(2);
    });

    it('keeps a local draft on every click, even while waiting', async () => {
      component.onSaveToServer();
      component.onSaveToServer();
      expect(autosave.saveDraftNow).toHaveBeenCalledTimes(2);
    });
  });
});
