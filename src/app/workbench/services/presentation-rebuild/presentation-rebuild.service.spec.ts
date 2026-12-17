import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { PresentationRebuildService } from './presentation-rebuild.service';
import {
  DiagramEntry,
  ServerStorageService,
} from '../../../tools/server-storage/services/server-storage.service';
import { ImportDomainStoryService } from '../../../tools/import/services/import-domain-story.service';
import { HtmlPresentationService } from '../../../tools/export/services/html-presentation.service';
import { ModelerService } from '../../../tools/modeler/services/modeler.service';
import { TitleService } from '../../../tools/title/services/title.service';
import { AutosaveService } from '../../../tools/autosave/services/autosave.service';
import { IconSetImportExportService } from '../../../tools/icon-set-config/services/icon-set-import-export.service';
import { IconDictionaryService } from '../../../tools/icon-set-config/services/icon-dictionary.service';
import { IconSet } from '../../../domain/entities/iconSet';

// Diagrams saved without a presentation (the old server never committed
// them) get one built in the browser, the same way Save builds it.
describe('PresentationRebuildService', () => {
  const alpha: DiagramEntry = { id: 'a', name: 'Alpha', savedAt: '' };
  const beta: DiagramEntry = { id: 'b', name: 'Beta', savedAt: '' };

  let storage: jasmine.SpyObj<ServerStorageService>;
  let importer: jasmine.SpyObj<ImportDomainStoryService>;
  let presentations: jasmine.SpyObj<HtmlPresentationService>;
  let modeler: jasmine.SpyObj<ModelerService>;
  let title: jasmine.SpyObj<TitleService>;
  let autosave: jasmine.SpyObj<AutosaveService>;
  let iconSets: jasmine.SpyObj<IconSetImportExportService>;
  let icons: jasmine.SpyObj<IconDictionaryService>;
  let service: PresentationRebuildService;
  const usersIconSet = { name: 'mine' } as unknown as IconSet;
  const defaultIconSet = { name: 'default' } as unknown as IconSet;

  beforeEach(() => {
    storage = jasmine.createSpyObj('storage', [
      'loadDiagramContent',
      'savePresentation',
    ]);
    importer = jasmine.createSpyObj('importer', [
      'importEgnText',
      'showEmptyStory',
    ]);
    presentations = jasmine.createSpyObj('presentations', [
      'generateHtmlString',
    ]);
    modeler = jasmine.createSpyObj('modeler', ['getModeler', 'reset']);
    title = jasmine.createSpyObj('title', ['reset']);
    autosave = jasmine.createSpyObj('autosave', ['pause', 'resume']);
    iconSets = jasmine.createSpyObj('iconSets', [
      'getStoredIconSetConfiguration',
    ]);
    iconSets.getStoredIconSetConfiguration.and.returnValue(usersIconSet);
    icons = jasmine.createSpyObj('icons', ['getDefaultIconSet']);
    icons.getDefaultIconSet.and.returnValue(defaultIconSet);

    storage.loadDiagramContent.and.callFake((id) => of({ story: id }));
    storage.savePresentation.and.returnValue(of(undefined));
    modeler.getModeler.and.returnValue('the modeler');
    // The HTML shows which diagram was on the canvas when it was built.
    presentations.generateHtmlString.and.callFake(
      async () =>
        `<html>${importer.importEgnText.calls.mostRecent().args[1]}</html>`,
    );

    TestBed.configureTestingModule({
      providers: [
        { provide: ServerStorageService, useValue: storage },
        { provide: ImportDomainStoryService, useValue: importer },
        { provide: HtmlPresentationService, useValue: presentations },
        { provide: ModelerService, useValue: modeler },
        { provide: TitleService, useValue: title },
        { provide: AutosaveService, useValue: autosave },
        { provide: IconSetImportExportService, useValue: iconSets },
        { provide: IconDictionaryService, useValue: icons },
      ],
    });
    service = TestBed.inject(PresentationRebuildService);
  });

  it('builds each presentation from the saved diagram', async () => {
    const result = await service.rebuild([alpha, beta]);

    expect(importer.importEgnText).toHaveBeenCalledWith(
      JSON.stringify({ story: 'a' }),
      'Alpha',
    );
    // Errors are thrown, not shown in an alert() per slide.
    expect(presentations.generateHtmlString).toHaveBeenCalledWith(
      'the modeler',
      { throwOnError: true },
    );
    expect(storage.savePresentation.calls.allArgs()).toEqual([
      ['a', '<html>Alpha</html>'],
      ['b', '<html>Beta</html>'],
    ]);
    expect(result).toEqual({ rebuilt: 2, unreadable: [], failed: [] });
  });

  it('keeps going when one diagram fails', async () => {
    storage.loadDiagramContent.and.callFake((id) =>
      id === 'a' ? throwError(() => new Error('502')) : of({ story: id }),
    );

    const result = await service.rebuild([alpha, beta]);

    expect(storage.savePresentation.calls.allArgs()).toEqual([
      ['b', '<html>Beta</html>'],
    ]);
    expect(result).toEqual({ rebuilt: 1, unreadable: [], failed: ['Alpha'] });
  });

  // Trying again cannot fix these, so they are reported apart.
  it('lists diagrams that cannot be opened separately', async () => {
    importer.importEgnText.and.callFake((_text, name) => {
      if (name === 'Alpha') throw new TypeError('not a diagram');
    });

    const result = await service.rebuild([alpha, beta]);

    expect(storage.savePresentation.calls.allArgs()).toEqual([
      ['b', '<html>Beta</html>'],
    ]);
    expect(result).toEqual({ rebuilt: 1, unreadable: ['Alpha'], failed: [] });
  });

  it('reports progress after each diagram', async () => {
    const progress: number[][] = [];
    await service.rebuild([alpha, beta], (done, total) =>
      progress.push([done, total]),
    );
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it('leaves an empty canvas behind', async () => {
    await service.rebuild([alpha]);
    expect(importer.showEmptyStory).toHaveBeenCalled();
    expect(title.reset).toHaveBeenCalled();
  });

  // Other people's diagrams pass through the canvas: none of them may end
  // up in the user's drafts or replace the user's icon set.
  it('pauses autosave until it is done, even when a diagram fails', async () => {
    storage.loadDiagramContent.and.returnValue(
      throwError(() => new Error('502')),
    );
    await service.rebuild([alpha]);
    expect(autosave.pause).toHaveBeenCalledBefore(storage.loadDiagramContent);
    expect(autosave.resume).toHaveBeenCalledTimes(1);
  });

  it("puts the user's icon set back", async () => {
    await service.rebuild([alpha, beta]);
    expect(iconSets.getStoredIconSetConfiguration).toHaveBeenCalledBefore(
      importer.importEgnText,
    );
    expect(importer.showEmptyStory).toHaveBeenCalledOnceWith(usersIconSet);
  });

  it('puts the default icon set back if the user had none', async () => {
    iconSets.getStoredIconSetConfiguration.and.returnValue(undefined);
    await service.rebuild([alpha]);
    expect(importer.showEmptyStory).toHaveBeenCalledOnceWith(defaultIconSet);
  });

  it('puts the default icon set back if the stored one is unreadable', async () => {
    iconSets.getStoredIconSetConfiguration.and.throwError('bad JSON');
    const result = await service.rebuild([alpha]);
    expect(result.rebuilt).toBe(1);
    expect(importer.showEmptyStory).toHaveBeenCalledOnceWith(defaultIconSet);
  });
});
