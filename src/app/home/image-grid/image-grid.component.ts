import { ChangeDetectorRef, Component, ElementRef, EventEmitter, HostListener, Input, OnChanges, OnDestroy, Output, ViewChild, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ImageEditorService } from '../../image-editor/image-editor.service';
import { SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AspectRatio } from 'src/_shared/aspect-ratio.interface';
import { MobiansImage } from 'src/_shared/mobians-image.interface';
import { v4 as uuidv4 } from 'uuid';
import { SharedService } from 'src/app/shared.service';
import { Subscription, map } from 'rxjs';
import { InpaintingMaskService } from 'src/app/inpainting-mask.service';
import { BlobMigrationService } from 'src/app/blob-migration.service';
import { buildImageMetadata } from 'src/app/image-metadata';
import { ResultImageActionsService } from './result-image-actions.service';
import { AprilFoolsService } from 'src/app/april-fools.service';
import { RingGameComponent } from './ring-game/ring-game.component';
import { RingLeaderboardComponent } from './ring-leaderboard/ring-leaderboard.component';
import { SignupNudgeComponent } from './signup-nudge/signup-nudge.component';
import { VideoHandoffService } from 'src/app/video/video-handoff.service';
import { NotifyMeComponent } from 'src/app/notifications/notify-me.component';
import { CharactersService, CharacterSaveSource } from 'src/app/characters/characters.service';
import { supportsLocalHistory } from 'src/app/history-storage';
import { StarterBlockComponent } from './starter-block/starter-block.component';
import { StarterCharacter } from 'src/app/starter-characters';


@Component({
    selector: 'app-image-grid',
    templateUrl: './image-grid.component.html',
    styleUrls: ['./image-grid.component.css'],
    standalone: true,
    imports: [CommonModule, RingGameComponent, RingLeaderboardComponent, SignupNudgeComponent, NotifyMeComponent, StarterBlockComponent]
})
export class ImageGridComponent implements OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  readonly imageEditor = inject(ImageEditorService);
  private readonly videoHandoff = inject(VideoHandoffService);
  private readonly characters = inject(CharactersService);

  // --- Examples for a first-time visitor, in place of the empty grid's "type a prompt" line. ---
  private readonly visitor = inject(SharedService);
  private readonly signedIn = toSignal(this.visitor.getUserData().pipe(map(user => !!user)), { initialValue: !!this.visitor.getUserDataValue() });
  private readonly promptText = toSignal(this.visitor.getPrompt(), { initialValue: this.visitor.getPromptValue() });
  /**
   * Only for visitors with no account and nothing in the prompt box: an example never replaces text
   * someone typed, and people who know the site keep the plain empty grid.
   */
  readonly showStarters = computed(() => !this.signedIn() && !(this.promptText() ?? '').trim());
  /** An example was tapped: the options panel writes its prompt and starts a free generation. */
  @Output() exampleChosen = new EventEmitter<StarterCharacter>();

  editWithAI(image: MobiansImage, event: Event) { event.stopPropagation(); this.imageEditor.open({ image }); }

  /**
   * The enlarged picture as something that can be saved as a character, or null when it cannot be:
   * an uploaded file has no prompt, and a character's own reference picture is already a saved look.
   * The enlarged copy carries no prompt or settings, so a result is looked up by its id.
   */
  get savableReference(): { image: MobiansImage; source: CharacterSaveSource } | null {
    const reference = this.sharedService.getReferenceImageValue();
    if (!reference || String(reference.UUID ?? '').startsWith('character-')) return null;
    const result = this.sharedService.getImagesValue().find(image => image.UUID === reference.UUID);
    const image = result ?? reference;
    // The result's own file, not the enlarged copy: that one may be a much larger PNG conversion.
    const blob = image.blob ?? reference.blob;
    if (!image.prompt?.trim() || !blob) return null;
    return { image: { ...image, blob }, source: result ? 'enlarged_result' : 'enlarged_history' };
  }

  saveCharacter(target: { image: MobiansImage; source: CharacterSaveSource }, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.characters.requestSave(target.image, target.image.characterId, undefined, target.source);
  }

  // --- Buttons on the result tiles. The visitor picks which ones show: Options > "Buttons on your images". ---
  private readonly resultActions = inject(ResultImageActionsService);
  /** History cannot keep these images (unsupported browser, or a failed save), so downloading is the way to keep them. */
  @Input() rescueDownload = false;
  /** Favorites belong to the history panel, so the grid only asks for the change. */
  @Output() favoriteToggle = new EventEmitter<MobiansImage>();

  /** Download cannot be switched off while it is the only way to keep the images. */
  get showDownload(): boolean { return this.resultActions.isOn('download') || this.rescueDownload || !supportsLocalHistory(); }
  get showVideo(): boolean { return this.resultActions.isOn('video'); }
  get showEdit(): boolean { return this.resultActions.isOn('edit') && this.imageEditor.available(); }
  /** A favorite is a saved history image: nothing to favorite while history does not have it. */
  get showFavorite(): boolean { return this.resultActions.isOn('favorite') && !this.rescueDownload && supportsLocalHistory(); }
  /** Same rule as the enlarged image: a character needs the prompt and the file. */
  showSaveCharacter(image: MobiansImage): boolean {
    return this.resultActions.isOn('character') && !!image.prompt?.trim() && !!image.blob;
  }
  /** How many buttons this tile shows. The stylesheet uses it to shrink them on a narrow tile. */
  tileActionCount(image: MobiansImage): number {
    return [this.showFavorite, this.showSaveCharacter(image), this.showEdit, this.showVideo, this.showDownload].filter(Boolean).length;
  }

  /** Looked up by id: the shared results are copied whenever the list changes, so a tile may hold an older copy. */
  isFavorite(image: MobiansImage): boolean {
    return !!(this.sharedService.getImagesValue().find(result => result.UUID === image.UUID) ?? image).favorite;
  }

  toggleFavorite(image: MobiansImage, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.favoriteToggle.emit(image);
  }

  saveTileAsCharacter(image: MobiansImage, event: Event): void {
    this.saveCharacter({ image, source: 'result_tile' }, event);
  }

  /** The editor gets the same file a download would, as it does from the history menu. */
  async editTileWithAI(image: MobiansImage, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    const blob = await this.getDownloadBlob(image);
    if (blob) this.imageEditor.open({ image: { ...image, blob } });
  }

  @ViewChild('imageCanvas') imageCanvas!: ElementRef<HTMLCanvasElement>;
  showImages: boolean[] = [];
  imagesIDs: string[] = [];
  imageExpanded: boolean = false;
  screenWidth: number;
  screenHeight: number = window.innerHeight;
  images: MobiansImage[] = [];
  downloadSlots: (MobiansImage | null)[] | null = null;
  private settledDownloadSlots: (MobiansImage | null)[] | null = null;
  get displaySlots(): (MobiansImage | null)[] { return this.downloadSlots ?? this.settledDownloadSlots ?? this.images; }
  prevRefImageBase64?: string;
  showReferenceImage: boolean = false;
  imagesJustChanged: boolean = false;

  private erasing = false;
  private imageSubscription!: Subscription;
  private downloadSlotsSubscription?: Subscription;
  private referenceImageSubscription!: Subscription;
  private maskSubscription!: Subscription;
  private previousImages: MobiansImage[] = [];

  @Input() inpaintingEnabled: boolean = true;
  @Input() showLoading: boolean = false;
  @Input() aspectRatio!: AspectRatio;
  @Input() queuePosition?: number;
  @Input() queueStatusMessage?: string;
  @Input() etaSeconds?: number;

  @Output() showGenerateWithReferenceImage = new EventEmitter<boolean>();
  @Output() inpaint_mask = new EventEmitter<string>();
  @Output() imageExpandedChange = new EventEmitter<boolean>();

  private objectUrls: string[] = [];

  // April Fools rotating queue messages
  aprilFoolsQueueMessage: string = '';
  private queueMessageInterval?: ReturnType<typeof setInterval>;

  // April Fools ring game
  @Output() ringsToSubmit = new EventEmitter<number>();

  // Formats ETA seconds into mm:ss
  formatEta(seconds?: number): string {
    if (seconds == null || !isFinite(seconds)) return '';
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const sec = s % 60;
    const mm = m.toString();
    const ss = sec < 10 ? '0' + sec : sec.toString();
    return `${mm}m ${ss}s`;
  }

  constructor(
    public sharedService: SharedService
    , private inpaintingMaskService: InpaintingMaskService
    , private blobMigrationService: BlobMigrationService
    , public aprilFools: AprilFoolsService
  ) {
    this.screenWidth = window.innerWidth;
    this.getScreenSize();
  }

  private ctx!: CanvasRenderingContext2D;
  private drawing = false;

  ngOnInit() {
    this.downloadSlotsSubscription = this.sharedService.getDownloadSlots().subscribe(slots => {
      if (slots === null && this.downloadSlots?.some(image => image === null)) {
        this.settledDownloadSlots = this.downloadSlots.some(image => image !== null) ? this.downloadSlots : null;
      } else if (slots !== null) {
        this.settledDownloadSlots = null;
      }
      if (slots !== null && this.downloadSlots === null) {
        this.showReferenceImage = false;
        this.imagesJustChanged = true;
        this.imageExpansionId++;
        this.imageExpandedChange.emit(false);
        this.inpaintingMaskService.clearCanvasData();
      }
      this.downloadSlots = slots;
      this.cdr.markForCheck();
    });
    this.imageSubscription = this.sharedService.getImages().subscribe(images => {
      if (this.downloadSlots === null) this.settledDownloadSlots = null;
      // Check if all 4 images have changed or modified
      if (this.downloadSlots === null && images.length === 4 && this.allImagesChanged(images)) {
        // Hide old ref image
        this.showReferenceImage = false;

        // Clear the canvas
        this.inpaintingMaskService.clearCanvasData();

        console.log('All 4 images changed or modified:', images);

        // Flag that the images just changed
        this.imagesJustChanged = true;
        this.imageExpandedChange.emit(false);
      }

      // Also display single-image updates and cleared results.
      this.images = images;
      // Update previous images for future comparison
      this.previousImages = images;
      this.cdr.markForCheck();
    });

    //  Check when the inpainting mask changes
    this.maskSubscription = this.inpaintingMaskService.canvasData$.subscribe(dataUrl => {
      if (dataUrl) {
        // Load the image from the Data URL
        const img = new Image();
        img.src = dataUrl;
        img.onload = () => {
          // Draw the image onto the canvas
          this.ctx.drawImage(img, 0, 0, this.imageCanvas.nativeElement.width, this.imageCanvas.nativeElement.height);
          const base64Image = this.saveCanvasAsBase64();
          this.inpaint_mask.emit(base64Image);
        };
      }
    });

    // Check when the reference image changes
    this.referenceImageSubscription = this.sharedService.getReferenceImage().subscribe(image => {
      if (image) {
        console.log('Reference Image changed:', image);
        this.showReferenceImage = true;
        this.sharedService.disableInstructions();
      }
      else if (this.showReferenceImage) {
        // Removed from outside the grid (a character load, "Remove reference image"):
        // show the results again instead of an empty frame.
        this.showReferenceImage = false;
        this.imageExpandedChange.emit(false);
        this.cdr.markForCheck();
      }
    });
  }

  private allImagesChanged(newImages: MobiansImage[]): boolean {
    // If the previousImages array is empty, return true
    if (this.previousImages.length === 0) {
      return true;
    }

    // Compare each image in the newImages array with the corresponding image in the previousImages array
    for (let i = 0; i < newImages.length; i++) {
      const newImage = newImages[i];
      const prevImage = this.previousImages[i];

      // Here, you'll need to define how you determine if an image is considered "changed."
      // This could be based on one or more properties, depending on your needs.
      // For example, you might compare the url strings:
      if (newImage.url == prevImage.url) {
        return false; // If any image hasn't changed, return false
      }
    }

    return true; // If all images have changed, return true
  }

  ngAfterViewInit() {
    const context = this.imageCanvas.nativeElement.getContext('2d');
    if (context !== null) {
      this.ctx = context;
      this.ctx.lineWidth = 50;
      this.ctx.lineJoin = "round";
      this.ctx.lineCap = "round";

      // Check if parentElement is not null before accessing its properties
      if (this.imageCanvas.nativeElement.parentElement !== null) {
        this.imageCanvas.nativeElement.width = this.aspectRatio.width;
        this.imageCanvas.nativeElement.height = this.aspectRatio.height;
      }

      // Make sure painting is disabled by default
      this.imageCanvas.nativeElement.style.pointerEvents = 'none';

    } else {
      throw new Error('Could not get 2D rendering context');
    }
  }

  toggleDrawingMode() {
    if (this.imageCanvas && this.imageCanvas.nativeElement) {
      // this.inpaintingEnabled = !this.inpaintingEnabled; // Flip the value of this.inpaintingEnabled
      console.log('Inpainting enabled: ' + this.inpaintingEnabled);
      this.imageCanvas.nativeElement.style.pointerEvents = this.inpaintingEnabled ? 'auto' : 'none';
      this.imageCanvas.nativeElement.style.visibility = this.inpaintingEnabled ? 'visible' : 'hidden';
    }
  }

  onMouseDown(e: MouseEvent) {
    if (!this.inpaintingEnabled) return;
    this.drawing = true;
    const rect = this.imageCanvas.nativeElement.getBoundingClientRect();
    this.ctx.beginPath();
    this.ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
    this.erasing = e.button === 2; // set erasing to true if right button is pressed
    if (this.erasing) {
      this.ctx.globalCompositeOperation = 'destination-out';
      this.ctx.lineWidth = 50; // you might want to adjust this
    } else {
      this.ctx.globalCompositeOperation = 'source-over';
      this.ctx.lineWidth = 50; // back to your original line width
    }
  }

  onMouseUp() {
    this.drawing = false;
    this.erasing = false; // reset erasing mode
    this.ctx.globalCompositeOperation = 'source-over'; // reset to normal drawing
    // Save the canvas as base64 image
    const base64Image = this.saveCanvasAsBase64();
    this.inpaint_mask.emit(base64Image);
  }

  onMouseMove(e: MouseEvent) {
    if (!this.inpaintingEnabled || !this.drawing) return;
    const rect = this.imageCanvas.nativeElement.getBoundingClientRect();
    this.ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    this.ctx.stroke();
    if (this.erasing) {
      this.ctx.globalCompositeOperation = 'destination-out';
    } else {
      this.ctx.globalCompositeOperation = 'source-over';
    }
  }

  resizeCanvas() {
    if (this.imageCanvas && this.imageCanvas.nativeElement) {
      this.imageCanvas.nativeElement.width = this.aspectRatio.width;
      this.imageCanvas.nativeElement.height = this.aspectRatio.height;

      // Set the styles again after resizing
      this.ctx.lineWidth = 80;
      this.ctx.lineJoin = "round";
      this.ctx.lineCap = "round";
    }
  }

  saveCanvasAsBase64(): string {
    if (this.imageCanvas && this.imageCanvas.nativeElement) {
      return this.imageCanvas.nativeElement.toDataURL();
    }
    throw new Error('Canvas not available');
  }

  @HostListener('window:resize', ['$event'])
  getScreenSize(event?: Event) {
    this.screenWidth = window.innerWidth;
  }

  isMobileView(): boolean {
    return this.screenWidth <= 600;
  }

  /**
   * Too low for the full sign-up prompt to sit under the queue status and the
   * "Notify me" button without touching them: a square or landscape image on a phone.
   */
  isShortGrid(): boolean {
    return (this.isMobileView() ? this.screenHeight : this.aspectRatio?.height ?? 512) < 420;
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['aspectRatio']) {
      if (this.aspectRatio.aspectRatio == 'square') {
        this.screenHeight = this.screenWidth;
        this.resizeCanvas();
      }
      else if (this.aspectRatio.aspectRatio == 'portrait') {
        this.screenHeight = this.screenWidth * 1.5;
        this.resizeCanvas();
      }
      else if (this.aspectRatio.aspectRatio == 'landscape') {
        this.screenHeight = this.screenWidth * 0.66;
        this.resizeCanvas();
      }
      else {
        console.log("Error: aspect ratio not recognized");
        this.screenHeight = this.screenWidth;
      }
    }
    // If inpainting status is sent from parent, toggle drawing mode
    if (changes['inpaintingEnabled']) {
      this.toggleDrawingMode();
    }
    // Queue position changed so update the queue position to the emited value
    if (changes['queuePosition']) {
      if (this.queuePosition != undefined) {
        this.queuePosition = changes['queuePosition'].currentValue;
      }
    }
    if (changes['showLoading'] && this.ctx) {
      // Clear the canvas
      this.ctx.clearRect(0, 0, this.imageCanvas.nativeElement.width, this.imageCanvas.nativeElement.height);
      this.inpaintingMaskService.clearCanvasData();
    }
    // Start/stop April Fools queue message rotation
    if (changes['showLoading']) {
      if (this.showLoading && this.aprilFools.isAprilFools()) {
        this.aprilFoolsQueueMessage = this.aprilFools.getNextQueueMessage();
        this.queueMessageInterval = setInterval(() => {
          this.aprilFoolsQueueMessage = this.aprilFools.getNextQueueMessage();
        }, 5000);
      } else {
        this.aprilFools.discardRingGameProgress();
        this.stopQueueMessageRotation();
      }
    }
    if (changes['referenceImage']) {
      if (this.images.length == 0 && this.sharedService.getReferenceImageValue() == null) {
        this.sharedService.enableInstructions();
      }
    }
  }

  allowDrop(event: DragEvent) {
    event.preventDefault();
  }

  // When reference image is dropped, set it as the reference image
  onDrop(event: DragEvent) {
    event.preventDefault();

    // Ensure dataTransfer is not null
    if (event.dataTransfer) {
      // Retrieve the file being dragged
      let file = event.dataTransfer.files[0];

      if (file) {
        this.processFile(file);
      }
    }
  }

  openFileDialog() {
    if (this.sharedService.getInstructionValue() && !this.showLoading && this.images.length < 1) {
      document.getElementById('fileInput')?.click();
    }
  }

  onFileSelected(event: Event) {
    // The target of this event is an HTMLInputElement, so we need to assert the type
    const target = event.target as HTMLInputElement;
    // The files property is a FileList, which is like an array of files
    let file: File | null = target.files ? target.files[0] : null;

    if (file) {
      this.processFile(file);
    }

    // Reset the value of the file input
    target.value = '';
  }

  processFile(file: File) {
    // Create a URL that points to the file
    let url = URL.createObjectURL(file);
    this.objectUrls.push(url);

    // Create new image element to get dimensions
    let img = new Image();
    img.src = url;

    img.onload = () => {
      // Calculate the aspect ratio (Square, Portrait, Landscape)
      let tempAspectRatio = img.naturalWidth / img.naturalHeight;

      // Set the reference image
      const referenceImage = {
        url: url,
        blob: file,
        width: img.naturalWidth,
        height: img.naturalHeight,
        aspectRatio: tempAspectRatio > 1.2 ? 'landscape' : tempAspectRatio < 0.80 ? 'portrait' : 'square',
        base64: '',
        UUID: uuidv4(),
      };

      // Convert the image to base64 and check if it is the same as the previous reference image if so don't set it
      let reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => {
        let base64Image = reader.result as string;
        if (this.prevRefImageBase64 != base64Image) {
          this.prevRefImageBase64 = base64Image;
          referenceImage.base64 = base64Image;
          // Set the base64 property of the reference image
          this.sharedService.setReferenceImage(referenceImage);
        }
        else {
          console.log("Reference image already exists");
          this.sharedService.disableInstructions();
          return;
        }

        // Turn off the instructions
        this.sharedService.disableInstructions();

        // Set the aspect ratio
        if (this.aspectRatio.aspectRatio == 'square') {
          this.screenHeight = this.screenWidth;
          this.resizeCanvas();
        }
        else if (this.aspectRatio.aspectRatio == 'portrait') {
          this.screenHeight = this.screenWidth * 1.5;
          this.resizeCanvas();
        }
        else if (this.aspectRatio.aspectRatio == 'landscape') {
          this.screenHeight = this.screenWidth * 0.66;
          this.resizeCanvas();
        }
        else {
          console.log("Error: aspect ratio not recognized");
          this.screenHeight = this.screenWidth;
        }
      }
    }
  }

  async downloadImage(image: MobiansImage, event?: Event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }

    let blob = await this.getDownloadBlob(image);
    if (!blob) return;
    // Converting to PNG drops the text chunks, so the prompt and settings are written back, as history downloads do.
    blob = await this.blobMigrationService.embedPngTextMetadata(blob, buildImageMetadata(image));

    const filename = this.buildDownloadFilename(image, blob.type);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* no-op */ }
    }, 0);
  }

  /** Open the video page with this image as the first frame (signing in first if needed). */
  async animateImage(image: MobiansImage, event?: Event): Promise<void> {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    await this.videoHandoff.animate(image, () => this.getDownloadBlob(image), 'image_grid');
  }

  private async getDownloadBlob(image: MobiansImage): Promise<Blob | null> {
    let blob: Blob | null | undefined;

    if (image.url) {
      try {
        const response = await fetch(image.url);
        blob = await response.blob();
      } catch (error) {
        console.warn('Failed to fetch image URL for download fallback', error);
      }
    }

    if (!blob && image.blob) {
      blob = image.blob;
    }

    if (!blob) return null;

    const lossyEnabled = this.sharedService.getGenerationRequestValue()?.lossy_images;
    if (!lossyEnabled && blob.type === 'image/webp') {
      blob = await this.blobMigrationService.convertWebPToPNG(blob);
    }

    return blob;
  }

  private buildDownloadFilename(image: MobiansImage, mimeType?: string): string {
    const ext = mimeType === 'image/webp' ? 'webp' : 'png';
    const id = image.UUID || `${Date.now()}`;
    return `mobians-${id}.${ext}`;
  }

  private imageExpansionId = 0;

  async expandImage(imageIndex: number, event: Event) {
    const expansionId = ++this.imageExpansionId;
    // If a reference image is set, don't expand the image and delete it
    if (this.sharedService.getReferenceImageValue() && !this.imagesJustChanged) {
      // if there are no regular images, show the instructions
      if (this.images.length == 0) {
        this.sharedService.enableInstructions();
      }
      else {
        this.sharedService.setReferenceImage(null);
        this.showReferenceImage = false;
        this.imageExpandedChange.emit(false);
      }
    }
    else {
      const positioned = this.downloadSlots ?? this.settledDownloadSlots;
      const imageInfo = positioned !== null && imageIndex !== 4 ? positioned[imageIndex] : this.sharedService.getImage(imageIndex);
      if (!imageInfo) return;

      // Native right-click/long-press saving uses the displayed blob, so apply
      // the same preference as the download button before expanding it.
      let blob: Blob | null;
      try {
        blob = await this.getDownloadBlob(imageInfo);
      } catch (error) {
        console.warn('Failed to prepare image for viewing', error);
        return;
      }
      const stillCurrent = positioned !== null && imageIndex !== 4
        ? this.sharedService.getImagesValue().some(image => image.UUID === imageInfo.UUID && image.blob === imageInfo.blob)
        : this.sharedService.getImage(imageIndex) === imageInfo;
      if (!blob || expansionId !== this.imageExpansionId || !stillCurrent) return;

      this.imagesJustChanged = false;

      // Calculate the aspect ratio (Square, Portrait, Landscape)
      const tempAspectRatio = imageInfo.width / imageInfo.height;

      // Set the reference image
      const referenceImage = {
        url: imageInfo.url,
        width: imageInfo.width,
        height: imageInfo.height,
        aspectRatio: tempAspectRatio > 1.2 ? 'landscape' : tempAspectRatio < 0.80 ? 'portrait' : 'square',
        blob,
        UUID: imageInfo.UUID,
        rating: imageInfo?.rating
      };
      this.sharedService.setReferenceImage(referenceImage);
      this.showReferenceImage = true;
      this.imageExpandedChange.emit(true);
    }
  }

  ngOnDestroy() {
    this.imageExpansionId++;
    this.imageSubscription?.unsubscribe();
    this.downloadSlotsSubscription?.unsubscribe();
    this.referenceImageSubscription?.unsubscribe();
    this.maskSubscription?.unsubscribe();
    this.stopQueueMessageRotation();
    // Revoke any object URLs created for local files to avoid memory leaks
    this.objectUrls.forEach((u) => {
      try { URL.revokeObjectURL(u); } catch { /* no-op */ }
    });
    this.objectUrls = [];
  }

  private stopQueueMessageRotation(): void {
    if (this.queueMessageInterval) {
      clearInterval(this.queueMessageInterval);
      this.queueMessageInterval = undefined;
    }
    this.aprilFoolsQueueMessage = '';
  }

  onRingsCollected(rings: number): void {
    if (rings > 0) {
      this.ringsToSubmit.emit(rings);
    }
  }
}
