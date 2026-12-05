import { Component, OnInit, OnDestroy, ChangeDetectorRef, NgZone } from '@angular/core';
import { AnnouncementsAdminComponent } from './announcements-admin/announcements-admin.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  AdminDynamicPromptCategoryStatus,
  DynamicPromptAdminCategory,
  DynamicPromptAdminLibraryResponse,
  DynamicPromptCommunityTemplate,
  DynamicPromptCustomCategory,
  DynamicPromptTemplateStatus,
  ManualLoraUploadRequest,
  StableDiffusionService,
} from '../stable-diffusion.service';
import { MessageService, ConfirmationService } from 'primeng/api';
import { Router } from '@angular/router';
import { AuthService } from '../auth/auth.service';
import { finalize, interval, Subscription } from 'rxjs';
import { environment } from 'src/environments/environment';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { MultiSelectModule } from 'primeng/multiselect';
import { PanelModule } from 'primeng/panel';
import { RippleModule } from 'primeng/ripple';
import { SelectButtonModule } from 'primeng/selectbutton';
import { TableModule } from 'primeng/table';
import { TabsModule } from 'primeng/tabs';
import { TagModule } from 'primeng/tag';
import { ToastModule } from 'primeng/toast';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { TooltipModule } from 'primeng/tooltip';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { VideoGenerationService } from '../video-generation.service';
import { VideoAdminState, VideoDesiredState } from 'src/_shared/video-generation.interface';

interface DownloaderStatus {
  status: string;
  current_lora: string | null;
  approved_count: number;
  updated_at: string | null;
  last_processed?: {
    name: string | null;
    status: string | null;
    error_message: string | null;
    updated_at: string | null;
  } | null;
}

interface DownloadHistoryItem {
  lora_name: string;
  version: string;
  status: string;
  error_message: string | null;
  version_id: number;
  downloaded_at: string;
}

type CommunityModerationContentType = 'templates' | 'categories';

@Component({
    selector: 'app-admin',
    templateUrl: './admin.component.html',
    styleUrls: ['./admin.component.css', './admin-mobile.css', './admin-needs-preview.css'],
    standalone: true,
    providers: [MessageService, ConfirmationService],
    imports: [
      CommonModule,
      FormsModule,
      RouterLink,
      ButtonModule,
      ConfirmDialogModule,
      DialogModule,
      InputTextModule,
      MultiSelectModule,
      PanelModule,
      RippleModule,
      SelectButtonModule,
      TableModule,
      TabsModule,
      TagModule,
      ToastModule,
      ToggleSwitchModule,
      TooltipModule,
      ProgressSpinnerModule,
      AnnouncementsAdminComponent
    ]
})
export class AdminComponent implements OnInit, OnDestroy {
  // Data
  allLoras: any[] = [];
  loraSuggestions: any[] = [];
  filteredAllLoras: any[] = [];
  filteredSuggestions: any[] = [];

  // UI State
  loadingLoras = false;
  loadingSuggestions = false;
  adminTab = 0;
  detailsDialogVisible = false;
  detailsDialogTitle = '';
  detailsJson = '';

  // Image preview dialog
  imagePreviewVisible = false;
  imagePreviewUrl = '';
  imagePreviewTitle = '';
  imagePreviewLoading = false;

  // Manual LoRA upload dialog
  manualLoraDialogVisible = false;
  uploadingManualLora = false;
  manualLoraModelFile: File | null = null;
  manualLoraPreviewFile: File | null = null;
  readonly manualLoraBaseModels = ['Pony', 'SD 1.5', 'Illustrious', 'Anima', 'Krea 2', 'MiniMax H3 Image'];
  manualLoraForm = {
    name: '',
    version: '',
    baseModel: 'Illustrious',
    triggerWords: '',
    creator: '',
    description: '',
    isNsfw: false,
    isMinor: false,
  };

  // Row expansion state (keys must match dataKey used in table)
  expandedRowKeysLoras: { [key: string]: boolean } = {};
  expandedRowKeysSuggestions: { [key: string]: boolean } = {};

  // Loading states for individual actions
  savingLora: { [key: string]: boolean } = {};
  processingSuggestion: { [key: string]: boolean } = {};
  uploadingLoraImage: { [key: string]: boolean } = {};

  // Suggestions view mode
  showRejectedSuggestions = false;

  // Inline editing state
  editingDisplayName: { [key: string]: boolean } = {};
  editDisplayNameValue: { [key: string]: string } = {};
  editingTriggerWords: { [key: string]: boolean } = {};
  editTriggerWordsValue: { [key: string]: string } = {};

  // Downloader status
  downloaderStatus: DownloaderStatus | null = null;
  downloadHistory: DownloadHistoryItem[] = [];
  readonly downloadHistoryLimit = 100;
  loadingDownloaderStatus = false;
  videoAdminState: VideoAdminState | null = null;
  loadingVideoService = false;
  savingVideoService = false;
  videoDesiredState: VideoDesiredState = 'maintenance';
  videoMaintenanceMessage = 'Video generation is temporarily under maintenance.';
  dynamicPromptLibrary: DynamicPromptAdminLibraryResponse | null = null;
  selectedDynamicCategoryId = '';
  dynamicCategoryEntriesText: Record<string, string> = {};
  loadingDynamicPromptLibrary = false;
  savingDynamicPromptLibrary = false;
  communityModerationContentType: CommunityModerationContentType = 'templates';
  communityModerationContentTypeOptions = [
    { label: 'Templates', value: 'templates' },
    { label: 'Categories', value: 'categories' },
  ];
  communityPromptTemplates: DynamicPromptCommunityTemplate[] = [];
  communityPromptStatus: DynamicPromptTemplateStatus | 'all' = 'approved';
  communityPromptStatusOptions = [
    { label: 'Shared', value: 'approved' },
    { label: 'Pending', value: 'pending' },
    { label: 'Hidden', value: 'hidden' },
    { label: 'Rejected', value: 'rejected' },
    { label: 'All', value: 'all' },
  ];
  communityCategories: DynamicPromptCustomCategory[] = [];
  communityCategoryStatus: AdminDynamicPromptCategoryStatus = 'public';
  communityCategoryStatusOptions = [
    { label: 'Shared', value: 'public' },
    { label: 'Hidden', value: 'hidden' },
    { label: 'All', value: 'all' },
  ];
  loadingCommunityPrompts = false;
  loadingCommunityCategories = false;
  processingCommunityPrompt: Record<string, boolean> = {};
  processingCommunityCategory: Record<string, boolean> = {};
  rejectPromptDialogVisible = false;
  rejectPromptReason = '';
  rejectPromptTarget: DynamicPromptCommunityTemplate | null = null;
  private statusPollingSubscription: Subscription | null = null;
  private initialRecoveryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private sdService: StableDiffusionService,
    private messageService: MessageService,
    private confirmationService: ConfirmationService,
    private router: Router,
    private authService: AuthService,
    private zone: NgZone,
    private cdr: ChangeDetectorRef,
    private videoService: VideoGenerationService,
  ) {}

  ngOnInit(): void {
    // Verify admin access on component init
    if (!this.authService.isAdmin()) {
      this.messageService.add({
        severity: 'error',
        summary: 'Access Denied',
        detail: 'You do not have admin privileges',
        life: 3000
      });
      this.router.navigate(['/']);
      return;
    }
    this.reloadAll();
    this.loadDownloaderStatus();
    this.loadDownloadHistory();
    this.loadDynamicPromptLibrary();
    this.loadVideoService();
    this.scheduleInitialLoadRecovery();
    // Poll downloader status every 10 seconds
    this.statusPollingSubscription = interval(10000).subscribe(() => {
      this.loadDownloaderStatus(true);
      this.loadVideoService(true);
    });
  }

  ngOnDestroy(): void {
    if (this.statusPollingSubscription) {
      this.statusPollingSubscription.unsubscribe();
    }
    if (this.initialRecoveryTimer) {
      clearTimeout(this.initialRecoveryTimer);
      this.initialRecoveryTimer = null;
    }
  }

  reloadAll(): void {
    this.loadAllLoras();
    this.loadSuggestions();
  }

  loadVideoService(silent = false): void {
    if (this.loadingVideoService) return;
    if (!silent) this.loadingVideoService = true;
    this.videoService.getAdminState().subscribe({
      next: (state) => {
        this.runInView(() => {
          this.videoAdminState = state;
          this.videoDesiredState = state.service.desired_state;
          this.videoMaintenanceMessage = state.service.maintenance_message || this.videoMaintenanceMessage;
          this.loadingVideoService = false;
        });
      },
      error: () => this.runInView(() => this.loadingVideoService = false),
    });
  }

  saveVideoService(): void {
    if (this.savingVideoService) return;
    this.savingVideoService = true;
    this.videoService.updateAdminState(this.videoDesiredState, this.videoMaintenanceMessage).subscribe({
      next: ({ service }) => {
        this.runInView(() => {
          if (this.videoAdminState) this.videoAdminState = { ...this.videoAdminState, service };
          this.videoDesiredState = service.desired_state;
          this.savingVideoService = false;
          this.messageService.add({
            severity: 'success',
            summary: 'Video service updated',
            detail: service.desired_state === 'draining' ? 'New jobs are blocked while the queue finishes.' : `Desired state is ${service.desired_state}.`,
          });
        });
        this.loadVideoService(true);
      },
      error: (error) => this.runInView(() => {
        this.savingVideoService = false;
        this.messageService.add({
          severity: 'error',
          summary: 'Update failed',
          detail: error?.error?.detail || 'The video service state could not be updated.',
        });
      }),
    });
  }

  formatVideoBytes(value: number | null | undefined): string {
    if (value === null || value === undefined) return 'Unknown';
    return `${(value / 1024 ** 3).toFixed(1)} GB`;
  }

  loadAllLoras(): void {
    this.loadingLoras = true;
    this.sdService.getLoras('all', 'full').subscribe({
      next: (rows: any[]) => {
        this.runInView(() => {
          this.allLoras = Array.isArray(rows) ? rows : [];
          this.expandedRowKeysLoras = {}; // reset
          this.buildLoraBaseModelOptions();
          this.updateNeedsPreviewCount();
          this.filterAllLoras();
        });
      },
      error: (err) => {
        this.runInView(() => {
          console.error('Failed to load all LoRAs', err);
        });
      }
    }).add(() => {
      this.runInView(() => {
        this.loadingLoras = false;
      });
    });
  }

  loadSuggestions(): void {
    this.loadingSuggestions = true;
    const status = this.showRejectedSuggestions ? 'rejected' : 'pending';
    this.sdService.getLoraSuggestions(status).subscribe({
      next: (rows: any[]) => {
        this.runInView(() => {
          this.loraSuggestions = Array.isArray(rows) ? rows : [];
          this.expandedRowKeysSuggestions = {}; // reset
          this.buildSuggestionBaseModelOptions();
          this.filterSuggestions();
        });
      },
      error: (err) => {
        this.runInView(() => {
          console.error('Failed to load LoRA suggestions', err);
        });
      }
    }).add(() => {
      this.runInView(() => {
        this.loadingSuggestions = false;
      });
    });
  }

  // Row actions with real API calls
  toggleActive(row: any): void {
    const loraId = row?.id;
    const loraKey = loraId ?? row?.name;
    if (loraId == null) {
      row.is_active = !row.is_active;
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Unable to update LoRA: missing id.',
        life: 5000
      });
      return;
    }

    this.savingLora[loraKey] = true;
    
    this.sdService.updateLora(loraId, { is_active: row.is_active }).subscribe({
      next: (response) => {
        this.messageService.add({
          severity: 'success',
          summary: 'Updated',
          detail: `${row.name} is now ${row.is_active ? 'active' : 'inactive'}`,
          life: 3000
        });
      },
      error: (err) => {
        // Revert the toggle on error
        row.is_active = !row.is_active;
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail: err?.error?.detail || 'Failed to update LoRA',
          life: 5000
        });
      },
      complete: () => {
        this.savingLora[loraKey] = false;
      }
    });
  }

  toggleNSFW(row: any): void {
    const loraId = row?.id;
    const loraKey = loraId ?? row?.name;
    if (loraId == null) {
      row.is_nsfw = !row.is_nsfw;
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Unable to update LoRA: missing id.',
        life: 5000
      });
      return;
    }

    this.savingLora[loraKey] = true;
    
    this.sdService.updateLora(loraId, { is_nsfw: row.is_nsfw }).subscribe({
      next: (response) => {
        this.messageService.add({
          severity: 'success',
          summary: 'Updated',
          detail: `${row.name} is now marked as ${row.is_nsfw ? 'NSFW' : 'SFW'}`,
          life: 3000
        });
      },
      error: (err) => {
        // Revert the toggle on error (the server refuses NSFW on a LoRA marked as depicting a minor)
        row.is_nsfw = !row.is_nsfw;
        this.savingLora[loraKey] = false;
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail: err?.error?.detail || 'Failed to update LoRA',
          life: 5000
        });
      },
      complete: () => {
        this.savingLora[loraKey] = false;
      }
    });
  }

  /**
   * "Depicts a minor": jobs that use such a LoRA get the minor safeguard (no explicit LoRAs beside it, sexual
   * terms removed or refused). The server refuses the switch while the LoRA is marked NSFW, and says so.
   */
  toggleMinor(row: any): void {
    const loraId = row?.id;
    const loraKey = loraId ?? row?.name;
    if (loraId == null) {
      row.is_minor = !row.is_minor;
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Unable to update LoRA: missing id.',
        life: 5000
      });
      return;
    }

    this.savingLora[loraKey] = true;
    this.sdService.updateLora(loraId, { is_minor: !!row.is_minor }).pipe(
      finalize(() => { this.savingLora[loraKey] = false; })
    ).subscribe({
      next: () => {
        this.messageService.add({
          severity: 'success',
          summary: 'Updated',
          detail: row.is_minor
            ? `${row.name} is now marked as depicting a minor`
            : `${row.name} is no longer marked as depicting a minor`,
          life: 3000
        });
        // The row may no longer belong in a Minor / Not minor view.
        this.filterAllLoras();
      },
      error: (err) => {
        row.is_minor = !row.is_minor;
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail: err?.error?.detail || 'Failed to update LoRA',
          life: 6000
        });
      }
    });
  }

  approveSuggestion(s: any): void {
    this.confirmationService.confirm({
      message: `Are you sure you want to approve "${s.name}"? This will add it to the active LoRA list.`,
      header: 'Confirm Approval',
      icon: 'pi pi-check-circle',
      acceptLabel: 'Approve',
      rejectLabel: 'Cancel',
      acceptButtonStyleClass: 'p-button-success',
      rejectButtonStyleClass: 'p-button-outlined',
      accept: () => this.doApproveSuggestion(s)
    });
  }

  private setSuggestionProcessingState(suggKey: string | number, isProcessing: boolean): void {
    this.runInView(() => {
      if (isProcessing) {
        this.processingSuggestion = {
          ...this.processingSuggestion,
          [suggKey]: true,
        };
        return;
      }

      const { [suggKey]: _removed, ...remaining } = this.processingSuggestion;
      this.processingSuggestion = remaining;
    });
  }

  private doApproveSuggestion(s: any): void {
    const suggKey = s.id || s.name;
    this.setSuggestionProcessingState(suggKey, true);

    this.sdService.approveSuggestion(s.id).pipe(
      finalize(() => this.setSuggestionProcessingState(suggKey, false))
    ).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.loraSuggestions = this.loraSuggestions.filter(x => x.id !== s.id);
          this.filterSuggestions();
          this.messageService.add({
            severity: 'success',
            summary: 'Approved',
            detail: response.message || `${s.name} has been approved`,
            life: 3000
          });
          this.loadAllLoras();
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Error',
            detail: err?.error?.detail || 'Failed to approve suggestion',
            life: 5000
          });
        });
      }
    });
  }

  rejectSuggestion(s: any): void {
    if (this.showRejectedSuggestions) {
      return;
    }
    this.confirmationService.confirm({
      message: `Are you sure you want to reject "${s.name}"? This action cannot be undone.`,
      header: 'Confirm Rejection',
      icon: 'pi pi-times-circle',
      acceptLabel: 'Reject',
      rejectLabel: 'Cancel',
      acceptButtonStyleClass: 'p-button-danger',
      rejectButtonStyleClass: 'p-button-outlined',
      accept: () => this.doRejectSuggestion(s)
    });
  }

  toggleRejectedSuggestions(): void {
    this.showRejectedSuggestions = !this.showRejectedSuggestions;
    this.loadSuggestions();
  }

  get suggestionsStatusLabel(): string {
    return this.showRejectedSuggestions ? 'Rejected' : 'Pending';
  }

  private doRejectSuggestion(s: any): void {
    const suggKey = s.id || s.name;
    this.setSuggestionProcessingState(suggKey, true);

    this.sdService.rejectSuggestion(s.id).pipe(
      finalize(() => this.setSuggestionProcessingState(suggKey, false))
    ).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.loraSuggestions = this.loraSuggestions.filter(x => x.id !== s.id);
          this.filterSuggestions();
          this.messageService.add({
            severity: 'info',
            summary: 'Rejected',
            detail: response.message || `${s.name} has been rejected`,
            life: 3000
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Error',
            detail: err?.error?.detail || 'Failed to reject suggestion',
            life: 5000
          });
        });
      }
    });
  }

  openDetailsDialog(title: string, obj: any): void {
    this.detailsDialogTitle = title;
    try {
      this.detailsJson = JSON.stringify(obj, null, 2);
    } catch {
      this.detailsJson = String(obj);
    }
    this.detailsDialogVisible = true;
  }

  openImagePreview(url: string, title: string): void {
    if (!url) return;
    // Force <img> to be destroyed so it never shows the previous image while
    // the newly-selected one is still downloading. The @if in the template
    // keys off both `imagePreviewVisible` and `imagePreviewUrl`, so clearing
    // the URL first guarantees a fresh <img> element on the next tick.
    this.imagePreviewUrl = '';
    this.imagePreviewTitle = title || 'Preview';
    this.imagePreviewVisible = true;
    this.imagePreviewLoading = true;
    setTimeout(() => {
      this.imagePreviewUrl = url;
    });
  }

  onImagePreviewHide(): void {
    this.imagePreviewUrl = '';
    this.imagePreviewTitle = '';
    this.imagePreviewLoading = false;
  }

  onImagePreviewLoad(): void {
    this.imagePreviewLoading = false;
  }

  onImagePreviewError(): void {
    this.imagePreviewLoading = false;
  }

  trackById(_idx: number, row: any): any {
    return row.id || row.name || row.version || row.image_url || _idx;
  }

  // Helpers for preview images
  isValidImageUrl(u: any): boolean {
    return typeof u === 'string' && /^(https?:\/\/|\/|data:)/i.test(u.trim());
  }

  getPreviewUrl(row: any): string | null {
    const u = row?.image_url || row?.preview || row?.thumbnail || row?.image;
    if (!this.isValidImageUrl(u)) return null;
    return this.resolveImageUrl(u);
  }

  getThumbUrl(imageUrl: string | null | undefined, width: number): string | null {
    if (!imageUrl) return null;
    imageUrl = this.resolveImageUrl(imageUrl);
    if (imageUrl.includes('/lora-image/')) {
      const separator = imageUrl.includes('?') ? '&' : '?';
      return `${imageUrl}${separator}w=${width}`;
    }
    if (imageUrl.includes('image.civitai.com')) {
      const widthPattern = /(\/)(original=\w+|width=\d+)(\/)/;
      if (widthPattern.test(imageUrl)) {
        return imageUrl.replace(widthPattern, `$1width=${width}$3`);
      }
      try {
        const parsed = new URL(imageUrl);
        if (parsed.searchParams.has('width') || parsed.searchParams.has('w')) {
          parsed.searchParams.set('width', String(width));
          parsed.searchParams.delete('w');
          return parsed.toString();
        }
      } catch {
        return imageUrl;
      }
      return imageUrl;
    }
    return imageUrl;
  }

  private resolveImageUrl(imageUrl: string): string {
    if (imageUrl.startsWith('/lora-image/')) {
      return `${environment.apiBaseUrl}${imageUrl}`;
    }
    return imageUrl;
  }

  isLoraExpanded(row: any): boolean {
    const key = row?.id ?? row?.name;
    return !!(key && this.expandedRowKeysLoras[key]);
  }

  isSuggestionExpanded(row: any): boolean {
    const key = row?.id ?? row?.name;
    return !!(key && this.expandedRowKeysSuggestions[key]);
  }

  isLoraSaving(row: any): boolean {
    const key = row?.id ?? row?.name;
    return !!this.savingLora[key];
  }

  isLoraImageUploading(row: any): boolean {
    const key = row?.id ?? row?.name;
    return !!this.uploadingLoraImage[key];
  }

  isSuggestionProcessing(row: any): boolean {
    const key = row?.id ?? row?.name;
    return !!this.processingSuggestion[key];
  }

  onLoraImageSelected(event: Event, row: any): void {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;
    const loraId = row?.id;
    const loraKey = loraId ?? row?.name;
    if (loraId == null) {
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Unable to update LoRA image: missing id.',
        life: 4000
      });
      input.value = '';
      return;
    }
    if (!file.type.startsWith('image/')) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Invalid File',
        detail: 'Please select an image file.',
        life: 4000
      });
      input.value = '';
      return;
    }

    this.uploadingLoraImage[loraKey] = true;
    this.sdService.uploadLoraImage(loraId, file).subscribe({
      next: (resp: any) => {
        const imageUrl = resp?.image_url || resp?.url || resp?.imageUrl;
        if (imageUrl) {
          row.image_url = imageUrl;
          this.updateLoraImageInList(loraId, imageUrl);
          this.updateNeedsPreviewCount();
        }
        this.messageService.add({
          severity: 'success',
          summary: 'Updated',
          detail: 'LoRA image updated successfully.',
          life: 3000
        });
      },
      error: (err) => {
        this.messageService.add({
          severity: 'error',
          summary: 'Upload Failed',
          detail: err?.error?.detail || 'Failed to upload LoRA image',
          life: 5000
        });
      },
      complete: () => {
        this.uploadingLoraImage[loraKey] = false;
      }
    });
    input.value = '';
  }

  private updateLoraImageInList(loraId: number, imageUrl: string): void {
    const target = this.allLoras.find((l) => l?.id === loraId);
    if (target) target.image_url = imageUrl;
    const filteredTarget = this.filteredAllLoras.find((l) => l?.id === loraId);
    if (filteredTarget) filteredTarget.image_url = imageUrl;
  }

  openManualLoraDialog(): void {
    this.resetManualLoraForm();
    this.manualLoraDialogVisible = true;
  }

  closeManualLoraDialog(): void {
    if (this.uploadingManualLora) return;
    this.manualLoraDialogVisible = false;
    this.resetManualLoraForm();
  }

  resetManualLoraForm(): void {
    this.manualLoraModelFile = null;
    this.manualLoraPreviewFile = null;
    this.manualLoraForm = {
      name: '',
      version: '',
      baseModel: 'Illustrious',
      triggerWords: '',
      creator: '',
      description: '',
      isNsfw: false,
      isMinor: false,
    };
  }

  onManualLoraFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0] || null;
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.safetensors')) {
      this.manualLoraModelFile = null;
      input.value = '';
      this.messageService.add({
        severity: 'warn',
        summary: 'Invalid File',
        detail: 'Please select a .safetensors file.',
        life: 4000
      });
      return;
    }

    this.manualLoraModelFile = file;
    if (!this.manualLoraForm.name.trim()) {
      this.manualLoraForm.name = file.name.replace(/\.safetensors$/i, '').trim();
    }
  }

  onManualLoraPreviewSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0] || null;
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      this.manualLoraPreviewFile = null;
      input.value = '';
      this.messageService.add({
        severity: 'warn',
        summary: 'Invalid Image',
        detail: 'Please select an image file for the preview.',
        life: 4000
      });
      return;
    }

    this.manualLoraPreviewFile = file;
  }

  canUploadManualLora(): boolean {
    return !!(
      this.manualLoraModelFile &&
      this.manualLoraPreviewFile &&
      this.manualLoraForm.name.trim() &&
      this.manualLoraForm.version.trim() &&
      this.manualLoraForm.baseModel &&
      !this.manualLoraMinorAndNsfw &&
      !this.uploadingManualLora
    );
  }

  /** The server refuses a LoRA marked both ways; the upload dialog says so and keeps Upload disabled. */
  get manualLoraMinorAndNsfw(): boolean {
    return this.manualLoraForm.isMinor && this.manualLoraForm.isNsfw;
  }

  submitManualLora(): void {
    if (!this.manualLoraModelFile || !this.manualLoraPreviewFile) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Missing Files',
        detail: 'Select both a safetensors file and a preview image.',
        life: 4000
      });
      return;
    }

    const name = this.manualLoraForm.name.trim();
    const version = this.manualLoraForm.version.trim();
    const baseModel = this.manualLoraForm.baseModel.trim();
    if (!name || !version || !baseModel) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Missing Details',
        detail: 'Name, version, and base model are required.',
        life: 4000
      });
      return;
    }

    const payload: ManualLoraUploadRequest = {
      file: this.manualLoraModelFile,
      previewImage: this.manualLoraPreviewFile,
      name,
      version,
      baseModel,
      triggerWords: this.manualLoraForm.triggerWords,
      creator: this.manualLoraForm.creator,
      description: this.manualLoraForm.description,
      isNsfw: this.manualLoraForm.isNsfw,
      isMinor: this.manualLoraForm.isMinor,
    };

    this.uploadingManualLora = true;
    this.sdService.uploadManualLora(payload).pipe(
      finalize(() => {
        this.uploadingManualLora = false;
      })
    ).subscribe({
      next: (response: any) => {
        const createdName = response?.lora?.name || name;
        this.manualLoraDialogVisible = false;
        this.resetManualLoraForm();
        this.messageService.add({
          severity: 'success',
          summary: 'LoRA Uploaded',
          detail: `${createdName} is live and available.`,
          life: 4000
        });
        this.loadAllLoras();
      },
      error: (err) => {
        this.messageService.add({
          severity: 'error',
          summary: 'Upload Failed',
          detail: err?.error?.detail || 'Failed to upload LoRA.',
          life: 6000
        });
      }
    });
  }

  // Name editing methods
  startEditName(row: any): void {
    const key = row?.id ?? row?.name;
    this.editingDisplayName[key] = true;
    this.editDisplayNameValue[key] = row.name || '';
  }

  cancelEditName(row: any): void {
    const key = row?.id ?? row?.name;
    this.editingDisplayName[key] = false;
    delete this.editDisplayNameValue[key];
  }

  saveName(row: any): void {
    const key = row?.id ?? row?.name;
    const loraId = row?.id;
    if (loraId == null) {
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Unable to rename LoRA: missing id.',
        life: 5000
      });
      return;
    }

    const newName = this.editDisplayNameValue[key]?.trim();
    
    if (!newName) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Invalid Name',
        detail: 'Name cannot be empty',
        life: 3000
      });
      return;
    }

    this.savingLora[key] = true;
    
    this.sdService.updateLora(loraId, { name: newName }).subscribe({
      next: (response) => {
        row.name = newName;
        this.editingDisplayName[key] = false;
        delete this.editDisplayNameValue[key];
        this.messageService.add({
          severity: 'success',
          summary: 'Updated',
          detail: `Name changed to "${newName}"`,
          life: 3000
        });
        // Reload to get fresh data since the key changed
        this.loadAllLoras();
      },
      error: (err) => {
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail: err?.error?.detail || 'Failed to update name',
          life: 5000
        });
      },
      complete: () => {
        this.savingLora[key] = false;
      }
    });
  }

  isEditingName(row: any): boolean {
    const key = row?.id ?? row?.name;
    return !!this.editingDisplayName[key];
  }

  getEditNameValue(row: any): string {
    const key = row?.id ?? row?.name;
    return this.editDisplayNameValue[key] || '';
  }

  setEditNameValue(row: any, value: string): void {
    const key = row?.id ?? row?.name;
    this.editDisplayNameValue[key] = value;
  }

  startEditTriggerWords(row: any): void {
    const key = row?.id ?? row?.name;
    this.editingTriggerWords[key] = true;
    this.editTriggerWordsValue[key] = this.normalizeTriggerWords(row?.trigger_words).join(', ');
  }

  cancelEditTriggerWords(row: any): void {
    const key = row?.id ?? row?.name;
    this.editingTriggerWords[key] = false;
    delete this.editTriggerWordsValue[key];
  }

  saveTriggerWords(row: any): void {
    const key = row?.id ?? row?.name;
    const loraId = row?.id;
    if (loraId == null) {
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Unable to update trigger words: missing id.',
        life: 5000
      });
      return;
    }

    const triggerWords = this.parseTriggerWordsInput(this.editTriggerWordsValue[key] || '');
    this.savingLora[key] = true;

    this.sdService.updateLora(loraId, { trigger_words: triggerWords }).subscribe({
      next: () => {
        this.updateLoraTriggerWordsInList(loraId, triggerWords);
        this.editingTriggerWords[key] = false;
        delete this.editTriggerWordsValue[key];
        this.messageService.add({
          severity: 'success',
          summary: 'Updated',
          detail: triggerWords.length > 0
            ? `Saved ${triggerWords.length} trigger word${triggerWords.length === 1 ? '' : 's'}`
            : 'Cleared trigger words',
          life: 3000
        });
      },
      error: (err) => {
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail: err?.error?.detail || 'Failed to update trigger words',
          life: 5000
        });
      },
      complete: () => {
        this.savingLora[key] = false;
      }
    });
  }

  isEditingTriggerWords(row: any): boolean {
    const key = row?.id ?? row?.name;
    return !!this.editingTriggerWords[key];
  }

  getEditTriggerWordsValue(row: any): string {
    const key = row?.id ?? row?.name;
    return this.editTriggerWordsValue[key] || '';
  }

  setEditTriggerWordsValue(row: any, value: string): void {
    const key = row?.id ?? row?.name;
    this.editTriggerWordsValue[key] = value;
  }

  getTriggerWordsSummary(row: any): string {
    const words = this.normalizeTriggerWords(row?.trigger_words);
    return words.length > 0 ? words.join(', ') : 'None';
  }

  private parseTriggerWordsInput(raw: string): string[] {
    return this.normalizeTriggerWords(raw);
  }

  private normalizeTriggerWords(value: unknown): string[] {
    let candidates: unknown[] = [];
    if (Array.isArray(value)) {
      candidates = value;
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        candidates = [];
      } else if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          candidates = Array.isArray(parsed) ? parsed : trimmed.split(/[\n,]/g);
        } catch {
          candidates = trimmed.split(/[\n,]/g);
        }
      } else {
        candidates = trimmed.split(/[\n,]/g);
      }
    }

    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of candidates) {
      if (item == null) continue;
      const cleaned = String(item).trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(cleaned);
    }
    return result;
  }

  private updateLoraTriggerWordsInList(loraId: number, triggerWords: string[]): void {
    const nextWords = [...triggerWords];
    const target = this.allLoras.find((l) => l?.id === loraId);
    if (target) target.trigger_words = nextWords;
    const filteredTarget = this.filteredAllLoras.find((l) => l?.id === loraId);
    if (filteredTarget) filteredTarget.trigger_words = nextWords;
  }

  getCivitAILink(row: any): string | null {
    const versionId = this.getCivitAIVersionId(row);
    const modelId = row?.model_id ?? row?.model_page_id ?? row?.modelId ?? row?.modelPageId;

    if (modelId && versionId) return `https://civitai.com/models/${modelId}?modelVersionId=${versionId}`;
    if (modelId) return `https://civitai.com/models/${modelId}`;
    if (versionId) return `https://civitai.com/api/v1/model-versions/${versionId}`;
    return null;
  }

  hasCivitAILink(row: any): boolean {
    return !!this.getCivitAILink(row);
  }

  private getCivitAIVersionId(row: any): number | null {
    const rawVersionId = row?.version_id ?? row?.model_version_id ?? row?.modelVersionId;
    const versionId = Number(rawVersionId);
    return Number.isFinite(versionId) && versionId > 0 ? versionId : null;
  }

  onCivitAiClick(event: Event, row: any): void {
    event.preventDefault();
    event.stopPropagation();

    const versionId = this.getCivitAIVersionId(row);
    if (!versionId) return;

    this.sdService.resolveCivitAiLink(versionId).subscribe({
      next: (res: any) => {
        const url = res?.url;
        if (!url) {
          this.messageService.add({
            severity: 'warn',
            summary: 'CivitAI',
            detail: 'Unable to resolve CivitAI link for this version.',
            life: 4000
          });
          return;
        }

        row.civitai_url = url;
        window.open(url, '_blank', 'noopener,noreferrer');
      },
      error: (err) => {
        const fallbackUrl = this.getCivitAILink(row);
        if (fallbackUrl) window.open(fallbackUrl, '_blank', 'noopener,noreferrer');

        this.messageService.add({
          severity: 'warn',
          summary: 'CivitAI',
          detail: err?.error?.detail || 'Failed to resolve CivitAI link.',
          life: 5000
        });
      }
    });
  }

  // ---------------- Filters (All LoRAs) ----------------
  loraSearch = '';
  selectedBaseModels: string[] = [];
  loraBaseModelOptions: { label: string; value: string }[] = [];
  activeFilter: 'any' | 'active' | 'inactive' = 'any';
  nsfwFilter: 'any' | 'nsfw' | 'sfw' = 'any';
  minorFilter: 'any' | 'minor' | 'not_minor' = 'any';
  // LoRAs the downloader saved without a preview (CivitAI returned none)
  needsPreviewOnly = false;
  needsPreviewCount = 0;
  activeOptions = [
    { label: 'Any', value: 'any' },
    { label: 'Active', value: 'active' },
    { label: 'Inactive', value: 'inactive' },
  ];
  nsfwOptions = [
    { label: 'Any', value: 'any' },
    { label: 'SFW', value: 'sfw' },
    { label: 'NSFW', value: 'nsfw' },
  ];
  minorOptions = [
    { label: 'Any', value: 'any' },
    { label: 'Minor', value: 'minor' },
    { label: 'Not minor', value: 'not_minor' },
  ];

  buildLoraBaseModelOptions(): void {
    const uniq = new Set<string>();
    for (const r of this.allLoras) if (r?.base_model) uniq.add(r.base_model);
    this.loraBaseModelOptions = Array.from(uniq).sort().map(v => ({ label: v, value: v }));
  }

  onLoraSearchChange(v: string): void {
    this.loraSearch = v;
    this.filterAllLoras();
  }

  filterAllLoras(): void {
    const q = (this.loraSearch || '').toLowerCase();
    const bases = new Set(this.selectedBaseModels || []);
    this.filteredAllLoras = (this.allLoras || []).filter(r => {
      const name = (r?.name || '').toLowerCase();
      const version = (r?.version || '').toLowerCase();
      const matchesText = !q || name.includes(q) || version.includes(q);
      const matchesBase = bases.size === 0 || (r?.base_model && bases.has(r.base_model));
      const matchesActive =
        this.activeFilter === 'any' ||
        (this.activeFilter === 'active' && !!r?.is_active) ||
        (this.activeFilter === 'inactive' && !r?.is_active);
      const matchesNSFW =
        this.nsfwFilter === 'any' ||
        (this.nsfwFilter === 'nsfw' && !!r?.is_nsfw) ||
        (this.nsfwFilter === 'sfw' && !r?.is_nsfw);
      const matchesMinor =
        this.minorFilter === 'any' ||
        (this.minorFilter === 'minor' && !!r?.is_minor) ||
        (this.minorFilter === 'not_minor' && !r?.is_minor);
      const matchesPreview = !this.needsPreviewOnly || this.needsPreview(r);
      return matchesText && matchesBase && matchesActive && matchesNSFW && matchesMinor && matchesPreview;
    });
  }

  needsPreview(row: any): boolean {
    return !this.getPreviewUrl(row);
  }

  updateNeedsPreviewCount(): void {
    this.needsPreviewCount = (this.allLoras || []).filter(r => this.needsPreview(r)).length;
    if (this.needsPreviewCount === 0) this.needsPreviewOnly = false;
  }

  toggleNeedsPreviewFilter(): void {
    this.needsPreviewOnly = !this.needsPreviewOnly;
    this.filterAllLoras();
  }

  showLorasNeedingPreview(): void {
    this.adminTab = 0;
    this.needsPreviewOnly = true;
    this.filterAllLoras();
  }

  // ---------------- Filters (Suggestions) ----------------
  suggSearch = '';
  submittedBySearch = '';
  selectedSuggBaseModels: string[] = [];
  suggBaseModelOptions: { label: string; value: string }[] = [];

  buildSuggestionBaseModelOptions(): void {
    const uniq = new Set<string>();
    for (const r of this.loraSuggestions) if (r?.base_model) uniq.add(r.base_model);
    this.suggBaseModelOptions = Array.from(uniq).sort().map(v => ({ label: v, value: v }));
  }

  onSuggSearchChange(v: string): void {
    this.suggSearch = v;
    this.filterSuggestions();
  }

  onSubmittedByChange(v: string): void {
    this.submittedBySearch = v;
    this.filterSuggestions();
  }

  filterSuggestions(): void {
    const q = (this.suggSearch || '').toLowerCase();
    const submitQ = (this.submittedBySearch || '').toLowerCase();
    const bases = new Set(this.selectedSuggBaseModels || []);
    this.filteredSuggestions = (this.loraSuggestions || []).filter(r => {
      const name = (r?.name || '').toLowerCase();
      const version = (r?.version || '').toLowerCase();
      const submitter = (r?.submitted_by || r?.username || '').toLowerCase();
      const matchesText = !q || name.includes(q) || version.includes(q);
      const matchesSubmitter = !submitQ || submitter.includes(submitQ);
      const matchesBase = bases.size === 0 || (r?.base_model && bases.has(r.base_model));
      return matchesText && matchesSubmitter && matchesBase;
    });
  }

  // ================ Downloader Status Methods ================

  loadDownloaderStatus(silent = false): void {
    if (!silent) this.loadingDownloaderStatus = true;
    this.sdService.getDownloaderStatus().subscribe({
      next: (status: DownloaderStatus) => {
        this.runInView(() => {
          this.downloaderStatus = status;
        });
      },
      error: (err) => {
        this.runInView(() => {
          if (!silent) {
            console.error('Failed to load downloader status', err);
          }
          // Set a default status indicating the service may be offline
          this.downloaderStatus = {
            status: 'offline',
            current_lora: null,
            approved_count: 0,
            updated_at: null,
            last_processed: null
          };
        });
      }
    }).add(() => {
      this.runInView(() => {
        if (!silent) this.loadingDownloaderStatus = false;
      });
    });
  }

  loadDownloadHistory(): void {
    this.sdService.getDownloadHistory(this.downloadHistoryLimit).subscribe({
      next: (history: DownloadHistoryItem[]) => {
        this.runInView(() => {
          this.downloadHistory = history || [];
        });
      },
      error: (err) => {
        this.runInView(() => {
          console.error('Failed to load download history', err);
        });
      }
    });
  }

  loadDynamicPromptLibrary(): void {
    this.loadingDynamicPromptLibrary = true;
    this.sdService.getAdminDynamicPromptLibrary().subscribe({
      next: (library) => {
        this.runInView(() => {
          this.dynamicPromptLibrary = library;
          this.dynamicCategoryEntriesText = {};
          for (const category of library.categories || []) {
            this.dynamicCategoryEntriesText[category.id] = (category.items || [])
              .filter((item) => item.is_active)
              .map((item) => item.value)
              .join('\n');
          }
          if (!this.selectedDynamicCategoryId && library.categories?.length) {
            this.selectedDynamicCategoryId = library.categories[0].id;
          }
        });
      },
      error: (err) => {
        this.runInView(() => {
          console.error('Failed to load dynamic prompt library', err);
          this.messageService.add({
            severity: 'error',
            summary: 'Prompt Library Error',
            detail: 'Could not load dynamic prompt library.',
            life: 4000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.loadingDynamicPromptLibrary = false;
      });
    });
  }

  selectDynamicCategory(categoryId: string): void {
    this.selectedDynamicCategoryId = categoryId;
  }

  get selectedDynamicCategory(): DynamicPromptAdminCategory | undefined {
    return this.dynamicPromptLibrary?.categories.find((category) => category.id === this.selectedDynamicCategoryId);
  }

  getDynamicCategoryEntries(category: DynamicPromptAdminCategory | undefined): string {
    return category ? this.dynamicCategoryEntriesText[category.id] || '' : '';
  }

  setDynamicCategoryEntries(category: DynamicPromptAdminCategory | undefined, value: string): void {
    if (!category) return;
    this.dynamicCategoryEntriesText[category.id] = value;
  }

  saveDynamicPromptLibrary(): void {
    const library = this.dynamicPromptLibrary;
    if (!library) return;

    this.savingDynamicPromptLibrary = true;
    this.sdService.updateAdminDynamicPromptLibrary({
      categories: library.categories.map((category) => ({
        id: category.id,
        label: category.label,
        description: category.description,
        token: category.token,
        display_order: category.display_order,
        is_active: category.is_active,
        entries: this.getDynamicCategoryEntries(category)
          .split(/\r?\n/)
          .map((entry) => entry.trim())
          .filter(Boolean),
      })),
      starter_templates: library.starter_templates.map((starter) => ({
        id: starter.id,
        name: starter.name,
        description: starter.description,
        token: starter.token,
        template: starter.template,
        display_order: starter.display_order,
        is_active: starter.is_active,
      })),
    }).subscribe({
      next: (updatedLibrary) => {
        this.runInView(() => {
          this.dynamicPromptLibrary = updatedLibrary;
          this.dynamicCategoryEntriesText = {};
          for (const category of updatedLibrary.categories || []) {
            this.dynamicCategoryEntriesText[category.id] = (category.items || [])
              .filter((item) => item.is_active)
              .map((item) => item.value)
              .join('\n');
          }
          this.messageService.add({
            severity: 'success',
            summary: 'Prompt Library Saved',
            detail: 'Dynamic prompt options are updated.',
            life: 3000,
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          console.error('Failed to save dynamic prompt library', err);
          this.messageService.add({
            severity: 'error',
            summary: 'Save Failed',
            detail: 'Could not save dynamic prompt library.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.savingDynamicPromptLibrary = false;
      });
    });
  }

  loadCommunityPromptTemplates(): void {
    this.loadingCommunityPrompts = true;
    this.sdService.getAdminDynamicPromptTemplates(this.communityPromptStatus).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.communityPromptTemplates = response.templates || [];
        });
      },
      error: (err) => {
        this.runInView(() => {
          console.error('Failed to load community prompt templates', err);
          this.messageService.add({
            severity: 'error',
            summary: 'Community Templates Error',
            detail: err?.error?.detail || 'Could not load shared templates.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.loadingCommunityPrompts = false;
      });
    });
  }

  onCommunityPromptStatusChange(status: DynamicPromptTemplateStatus | 'all'): void {
    this.communityPromptStatus = status;
    this.loadCommunityPromptTemplates();
  }

  loadCommunityCategories(): void {
    this.loadingCommunityCategories = true;
    this.sdService.getAdminDynamicPromptCategories(this.communityCategoryStatus).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.communityCategories = response.categories || [];
        });
      },
      error: (err) => {
        this.runInView(() => {
          console.error('Failed to load community categories', err);
          this.messageService.add({
            severity: 'error',
            summary: 'Community Categories Error',
            detail: err?.error?.detail || 'Could not load shared categories.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.loadingCommunityCategories = false;
      });
    });
  }

  onCommunityCategoryStatusChange(status: AdminDynamicPromptCategoryStatus): void {
    this.communityCategoryStatus = status;
    this.loadCommunityCategories();
  }

  onCommunityModerationContentTypeChange(contentType: CommunityModerationContentType): void {
    this.communityModerationContentType = contentType;
    if (this.adminTab === 4) {
      this.loadActiveCommunityModerationContent();
    }
  }

  isCommunityPromptProcessing(template: DynamicPromptCommunityTemplate): boolean {
    return !!this.processingCommunityPrompt[template.id];
  }

  isCommunityCategoryProcessing(category: DynamicPromptCustomCategory): boolean {
    return !!this.processingCommunityCategory[category.id];
  }

  approveCommunityPrompt(template: DynamicPromptCommunityTemplate): void {
    this.confirmationService.confirm({
      message: `Approve "${template.title}" for the public prompt gallery?`,
      header: 'Approve Prompt Template',
      icon: 'bi bi-check-circle',
      accept: () => this.doApproveCommunityPrompt(template),
    });
  }

  private doApproveCommunityPrompt(template: DynamicPromptCommunityTemplate): void {
    this.processingCommunityPrompt[template.id] = true;
    this.sdService.approveAdminDynamicPromptTemplate(template.id).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.applyCommunityPromptReviewUpdate(response.template);
          this.messageService.add({
            severity: 'success',
            summary: 'Prompt Approved',
            detail: `${response.template.title} is now public.`,
            life: 3000,
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Approval Failed',
            detail: err?.error?.detail || 'Could not approve prompt template.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.processingCommunityPrompt[template.id] = false;
      });
    });
  }

  openRejectCommunityPrompt(template: DynamicPromptCommunityTemplate): void {
    this.rejectPromptTarget = template;
    this.rejectPromptReason = '';
    this.rejectPromptDialogVisible = true;
  }

  closeRejectCommunityPrompt(): void {
    this.rejectPromptDialogVisible = false;
    this.rejectPromptTarget = null;
    this.rejectPromptReason = '';
  }

  confirmRejectCommunityPrompt(): void {
    const template = this.rejectPromptTarget;
    const reason = this.rejectPromptReason.trim();
    if (!template) return;
    if (reason.length < 3) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Reason Required',
        detail: 'Add a short rejection reason before sending.',
        life: 3000,
      });
      return;
    }

    this.processingCommunityPrompt[template.id] = true;
    this.sdService.rejectAdminDynamicPromptTemplate(template.id, reason).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.applyCommunityPromptReviewUpdate(response.template);
          this.closeRejectCommunityPrompt();
          this.messageService.add({
            severity: 'info',
            summary: 'Prompt Rejected',
            detail: `${response.template.title} was sent back to the creator.`,
            life: 3000,
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Rejection Failed',
            detail: err?.error?.detail || 'Could not reject prompt template.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.processingCommunityPrompt[template.id] = false;
      });
    });
  }

  restoreCommunityPrompt(template: DynamicPromptCommunityTemplate): void {
    this.confirmationService.confirm({
      message: `Restore "${template.title}" to its previous moderation state?`,
      header: 'Restore Prompt Template',
      icon: 'bi bi-arrow-counterclockwise',
      accept: () => this.doRestoreCommunityPrompt(template),
    });
  }

  private doRestoreCommunityPrompt(template: DynamicPromptCommunityTemplate): void {
    this.processingCommunityPrompt[template.id] = true;
    this.sdService.restoreAdminDynamicPromptTemplate(template.id).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.applyCommunityPromptReviewUpdate(response.template);
          this.messageService.add({
            severity: 'success',
            summary: 'Prompt Restored',
            detail: `${response.template.title} is visible again.`,
            life: 3000,
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Restore Failed',
            detail: err?.error?.detail || 'Could not restore prompt template.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.processingCommunityPrompt[template.id] = false;
      });
    });
  }

  hideCommunityPrompt(template: DynamicPromptCommunityTemplate): void {
    this.confirmationService.confirm({
      message: `Hide "${template.title}" from users?`,
      header: 'Hide Prompt Template',
      icon: 'bi bi-eye-slash',
      acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.doHideCommunityPrompt(template),
    });
  }

  private doHideCommunityPrompt(template: DynamicPromptCommunityTemplate): void {
    this.processingCommunityPrompt[template.id] = true;
    this.sdService.hideAdminDynamicPromptTemplate(template.id).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.applyCommunityPromptReviewUpdate(response.template);
          this.messageService.add({
            severity: 'warn',
            summary: 'Prompt Hidden',
            detail: `${response.template.title} is hidden from community discovery.`,
            life: 3000,
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Hide Failed',
            detail: err?.error?.detail || 'Could not hide prompt template.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.processingCommunityPrompt[template.id] = false;
      });
    });
  }

  private applyCommunityPromptReviewUpdate(template: DynamicPromptCommunityTemplate): void {
    if (this.communityPromptStatus !== 'all' && template.status !== this.communityPromptStatus) {
      this.communityPromptTemplates = this.communityPromptTemplates.filter((item) => item.id !== template.id);
      return;
    }
    const existingIndex = this.communityPromptTemplates.findIndex((item) => item.id === template.id);
    if (existingIndex >= 0) {
      this.communityPromptTemplates = this.communityPromptTemplates.map((item) => item.id === template.id ? template : item);
      return;
    }
    this.communityPromptTemplates = [template, ...this.communityPromptTemplates];
  }

  hideCommunityCategory(category: DynamicPromptCustomCategory): void {
    this.confirmationService.confirm({
      message: `Hide "${category.title}" from users?`,
      header: 'Hide Category',
      icon: 'bi bi-eye-slash',
      acceptButtonStyleClass: 'p-button-danger',
      accept: () => this.doHideCommunityCategory(category),
    });
  }

  private doHideCommunityCategory(category: DynamicPromptCustomCategory): void {
    this.processingCommunityCategory[category.id] = true;
    this.sdService.hideAdminDynamicPromptCategory(category.id).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.applyCommunityCategoryReviewUpdate(response.category);
          this.messageService.add({
            severity: 'warn',
            summary: 'Category Hidden',
            detail: `${response.category.title} is hidden from community discovery.`,
            life: 3000,
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Hide Failed',
            detail: err?.error?.detail || 'Could not hide category.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.processingCommunityCategory[category.id] = false;
      });
    });
  }

  restoreCommunityCategory(category: DynamicPromptCustomCategory): void {
    this.confirmationService.confirm({
      message: `Restore "${category.title}" to the community list?`,
      header: 'Restore Category',
      icon: 'bi bi-arrow-counterclockwise',
      accept: () => this.doRestoreCommunityCategory(category),
    });
  }

  private doRestoreCommunityCategory(category: DynamicPromptCustomCategory): void {
    this.processingCommunityCategory[category.id] = true;
    this.sdService.restoreAdminDynamicPromptCategory(category.id).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.applyCommunityCategoryReviewUpdate(response.category);
          this.messageService.add({
            severity: 'success',
            summary: 'Category Restored',
            detail: `${response.category.title} is visible again.`,
            life: 3000,
          });
        });
      },
      error: (err) => {
        this.runInView(() => {
          this.messageService.add({
            severity: 'error',
            summary: 'Restore Failed',
            detail: err?.error?.detail || 'Could not restore category.',
            life: 5000,
          });
        });
      },
    }).add(() => {
      this.runInView(() => {
        this.processingCommunityCategory[category.id] = false;
      });
    });
  }

  private applyCommunityCategoryReviewUpdate(category: DynamicPromptCustomCategory): void {
    if (this.communityCategoryStatus !== 'all' && category.status !== this.communityCategoryStatus) {
      this.communityCategories = this.communityCategories.filter((item) => item.id !== category.id);
      return;
    }
    const existingIndex = this.communityCategories.findIndex((item) => item.id === category.id);
    if (existingIndex >= 0) {
      this.communityCategories = this.communityCategories.map((item) => item.id === category.id ? category : item);
      return;
    }
    this.communityCategories = [category, ...this.communityCategories];
  }

  get communityModerationCount(): number {
    return this.communityModerationContentType === 'templates'
      ? this.communityPromptTemplates.length
      : this.communityCategories.length;
  }

  get communityModerationTypeLabel(): string {
    return this.communityModerationContentType === 'templates' ? 'templates' : 'categories';
  }

  getCommunityPromptStatusLabel(status: string): string {
    switch (status) {
      case 'approved': return 'Shared';
      case 'pending': return 'Pending';
      case 'rejected': return 'Rejected';
      case 'hidden': return 'Hidden';
      default: return status;
    }
  }

  getCommunityCategoryStatusLabel(status: string): string {
    switch (status) {
      case 'public': return 'Shared';
      case 'hidden': return 'Hidden';
      default: return status;
    }
  }

  getCommunityPromptStatusSeverity(status: string): 'success' | 'warn' | 'danger' | 'secondary' | 'info' | 'contrast' | undefined {
    switch (status) {
      case 'approved': return 'success';
      case 'pending': return 'warn';
      case 'rejected': return 'danger';
      case 'hidden': return 'secondary';
      default: return 'info';
    }
  }

  getCommunityCategoryStatusSeverity(status: string): 'success' | 'warn' | 'danger' | 'secondary' | 'info' | 'contrast' | undefined {
    switch (status) {
      case 'public': return 'success';
      case 'hidden': return 'secondary';
      default: return 'info';
    }
  }

  private loadActiveCommunityModerationContent(): void {
    if (this.communityModerationContentType === 'templates') {
      this.loadCommunityPromptTemplates();
      return;
    }
    this.loadCommunityCategories();
  }

  onAdminTabChange(event: unknown): void {
    const nextTab = this.parseTabValue(event);
    this.adminTab = nextTab;

    if (nextTab === 0 && !this.loadingLoras && this.allLoras.length === 0) {
      this.loadAllLoras();
      return;
    }

    if (nextTab === 1 && !this.loadingSuggestions && this.loraSuggestions.length === 0) {
      this.loadSuggestions();
      return;
    }

    if (nextTab === 2) {
      if (!this.loadingDownloaderStatus && !this.downloaderStatus) {
        this.loadDownloaderStatus();
      }
      if (this.downloadHistory.length === 0) {
        this.loadDownloadHistory();
      }
    }

    if (nextTab === 3 && !this.loadingDynamicPromptLibrary && !this.dynamicPromptLibrary) {
      this.loadDynamicPromptLibrary();
    }

    if (nextTab === 4) {
      const shouldLoadTemplates = this.communityModerationContentType === 'templates' && !this.loadingCommunityPrompts && this.communityPromptTemplates.length === 0;
      const shouldLoadCategories = this.communityModerationContentType === 'categories' && !this.loadingCommunityCategories && this.communityCategories.length === 0;
      if (shouldLoadTemplates || shouldLoadCategories) {
        this.loadActiveCommunityModerationContent();
      }
    }

    if (nextTab === 5 && !this.loadingVideoService) {
      this.loadVideoService();
    }
  }

  private parseTabValue(event: unknown): number {
    if (typeof event === 'number' && Number.isFinite(event)) return event;
    if (typeof event === 'string') {
      const parsed = Number(event);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    if (event && typeof event === 'object' && 'value' in (event as Record<string, unknown>)) {
      return this.parseTabValue((event as Record<string, unknown>)['value']);
    }
    return 0;
  }

  private scheduleInitialLoadRecovery(): void {
    if (this.initialRecoveryTimer) {
      clearTimeout(this.initialRecoveryTimer);
    }

    this.initialRecoveryTimer = setTimeout(() => {
      if (!this.loadingLoras && this.allLoras.length === 0) {
        this.loadAllLoras();
      }
      if (!this.loadingSuggestions && this.loraSuggestions.length === 0) {
        this.loadSuggestions();
      }
      if (!this.loadingDownloaderStatus && !this.downloaderStatus) {
        this.loadDownloaderStatus();
      }
      if (this.downloadHistory.length === 0) {
        this.loadDownloadHistory();
      }
    }, 1200);
  }

  private runInView(fn: () => void): void {
    const apply = () => {
      fn();
      try {
        this.cdr.detectChanges();
      } catch {
        // Ignore if detection runs after destroy.
      }
    };

    if (NgZone.isInAngularZone()) {
      apply();
      return;
    }

    this.zone.run(apply);
  }

  getStatusSeverity(status: string): 'success' | 'warn' | 'danger' | 'secondary' | 'info' | 'contrast' | undefined {
    switch (status?.toLowerCase()) {
      case 'idle': return 'success';
      case 'downloading': return 'info';
      case 'checking': return 'info';
      case 'error': return 'danger';
      case 'stopped': return 'warn';
      case 'offline': return 'danger';
      default: return 'secondary';
    }
  }

  getStatusIcon(status: string): string {
    switch (status?.toLowerCase()) {
      case 'idle': return 'bi bi-check-circle';
      case 'downloading': return 'bi bi-download';
      case 'checking': return 'bi bi-search';
      case 'error': return 'bi bi-exclamation-triangle';
      case 'stopped': return 'bi bi-stop-circle';
      case 'offline': return 'bi bi-wifi-off';
      default: return 'bi bi-question-circle';
    }
  }

  getHistoryStatusIcon(status: string): string {
    switch (status?.toLowerCase()) {
      case 'success':
      case 'downloaded': return 'bi bi-check-circle-fill text-success';
      case 'downloading': return 'bi bi-arrow-down-circle-fill text-warning';
      case 'failed': return 'bi bi-x-circle-fill text-danger';
      case 'skipped': return 'bi bi-skip-forward-fill text-warning';
      default: return 'bi bi-question-circle';
    }
  }

  isDownloadedWithNote(item: DownloadHistoryItem): boolean {
    return item.status?.toLowerCase() === 'downloaded' && !!item.error_message?.trim();
  }

  getDownloadFailureReason(item: DownloadHistoryItem): string {
    const status = item.status?.toLowerCase();
    if (status === 'downloading') return 'Download in progress';
    // A downloaded row keeps a note when it still needs attention (no preview image).
    if (status !== 'failed') return item.error_message?.trim() || 'Completed successfully';

    const message = item.error_message?.trim();
    if (!message) return 'No failure details were recorded.';
    if (message === 'Download failed after retries') {
      return 'CivitAI download failed. This legacy entry was recorded before upstream error details were captured.';
    }
    return message;
  }

  formatDate(dateStr: string | null): string {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleString();
  }
}
