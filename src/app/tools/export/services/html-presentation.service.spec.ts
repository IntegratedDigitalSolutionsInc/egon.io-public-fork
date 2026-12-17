import { TestBed } from '@angular/core/testing';

import { HtmlPresentationService } from './html-presentation.service';
import { MockProviders } from 'ng-mocks';
import { ElementRegistryService } from '../../../domain/services/element-registry.service';
import { DialogService } from '../../../domain/services/dialog.service';
import { StoryCreatorService } from '../../replay/services/story-creator.service';
import { ReplayService } from '../../replay/services/replay.service';
import { TitleService } from '../../title/services/title.service';

describe('HtmlPresentationService', () => {
  let service: HtmlPresentationService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MockProviders(
          ElementRegistryService,
          DialogService,
          StoryCreatorService,
          ReplayService,
          TitleService,
        ),
      ],
    });
    service = TestBed.inject(HtmlPresentationService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});

describe('HtmlPresentationService when the SVG export fails', () => {
  let service: HtmlPresentationService;
  let replay: ReplayService;
  const brokenModeler = {
    fitStoryToScreen: () => undefined,
    saveSVG: () => Promise.reject(new Error('svg broke')),
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MockProviders(
          ElementRegistryService,
          DialogService,
          StoryCreatorService,
          ReplayService,
          TitleService,
        ),
      ],
    });
    service = TestBed.inject(HtmlPresentationService);
    replay = TestBed.inject(ReplayService);
    spyOn(replay, 'stopReplay');
    spyOn(replay, 'getCurrentSentenceNumber').and.returnValue(1);
    spyOn(replay, 'getMaxSentenceNumber').and.returnValue(1);
    spyOn(window, 'alert');
  });

  // Rebuilding presentations: a broken diagram counts as failed, with no
  // alert() per slide, and replay mode never stays on.
  it('rejects instead of alerting when asked to, and stops the replay', async () => {
    await expectAsync(
      service.generateHtmlString(brokenModeler, { throwOnError: true }),
    ).toBeRejectedWithError('svg broke');
    expect(window.alert).not.toHaveBeenCalled();
    expect(replay.stopReplay).toHaveBeenCalled();
  });

  it('still alerts by default (Save and Export)', async () => {
    // Whether building from the template works doesn't matter here.
    await service.generateHtmlString(brokenModeler).catch(() => undefined);
    expect(window.alert).toHaveBeenCalled();
    expect(replay.stopReplay).toHaveBeenCalled();
  });
});
