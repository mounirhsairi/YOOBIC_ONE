import { Request, Response } from 'express';
import { FormTemplate, Task, TaskSubmission } from '../models';

export const listForms = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const forms = await FormTemplate.findAll({
      where: { organizationId: orgId },
      order: [['updatedAt', 'DESC']],
    });
    res.json({ success: true, data: forms });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const getForm = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const form = await FormTemplate.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!form) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Form not found' } });
      return;
    }
    res.json({ success: true, data: form });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const createForm = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const body = req.body;
    const form = await FormTemplate.create({
      organizationId: orgId,
      title: body.title,
      description: body.description || null,
      category: body.category || 'OPERATIONS',
      pages: body.pages || [],
      estimatedDurationMinutes: body.estimatedDurationMinutes ?? null,
      isActive: body.isActive ?? true,
    });
    res.status(201).json({ success: true, data: form });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const updateForm = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const form = await FormTemplate.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!form) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Form not found' } });
      return;
    }
    const { title, description, category, pages, estimatedDurationMinutes, isActive } = req.body;
    if (title !== undefined) form.title = title;
    if (description !== undefined) form.description = description;
    if (category !== undefined) form.category = category;
    if (pages !== undefined) form.pages = pages;
    if (estimatedDurationMinutes !== undefined) form.estimatedDurationMinutes = estimatedDurationMinutes;
    if (isActive !== undefined) form.isActive = isActive;
    await form.save();
    res.json({ success: true, data: form });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const deleteForm = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const form = await FormTemplate.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!form) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Form not found' } });
      return;
    }
    await form.destroy();
    res.json({ success: true, data: { message: 'Form deleted' } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

/** Full mission payload for mobile: task + form + progress */
export const getMission = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const task = await Task.findOne({
      where: { id: req.params.taskId, organizationId: orgId },
      include: [
        { model: FormTemplate, as: 'formTemplate' },
      ],
    });
    if (!task) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Mission not found' } });
      return;
    }

    const form = (task as any).formTemplate;
    const pages = form?.pages || [];
    let photoCount = 0;
    let questionCount = 0;
    for (const p of pages) {
      for (const f of p.fields || []) {
        if (f.type === 'photo') photoCount += f.max || 1;
        if (['yes_no', 'select', 'text', 'number', 'textarea'].includes(f.type)) questionCount += 1;
      }
    }

    // Merge answers from formProgress + latest submission (so operator/admin always see full answers)
    const submissions = await TaskSubmission.findAll({
      where: { taskId: task.id },
      order: [['submittedAt', 'DESC']],
      limit: 5,
    });
    const mergedAnswers: Record<string, any> = { ...((task.formProgress as any)?.answers || {}) };
    for (const sub of submissions) {
      const cr = (sub as any).checklistResponses || {};
      Object.keys(cr).forEach((k) => {
        if (cr[k] !== undefined && cr[k] !== null && cr[k] !== '') mergedAnswers[k] = cr[k];
      });
    }
    // Prefer latest submission overwriting
    if (submissions[0]) {
      const latest = (submissions[0] as any).checklistResponses || {};
      Object.assign(mergedAnswers, latest);
    }

    const baseProgress = (task.formProgress as any) || {
      startedAt: null,
      currentPageIndex: 0,
      completedPages: [],
    };
    const progress = {
      ...baseProgress,
      answers: mergedAnswers,
      completedPages:
        baseProgress.completedPages?.length > 0
          ? baseProgress.completedPages
          : pages.length
            ? Array.from({ length: pages.length }, (_, i) => i)
            : [],
    };

    res.json({
      success: true,
      data: {
        task,
        form: form
          ? {
              id: form.id,
              title: form.title,
              description: form.description,
              category: form.category,
              pages,
              estimatedDurationMinutes: form.estimatedDurationMinutes,
              contentSummary: {
                pages: pages.length,
                photos: photoCount,
                questions: questionCount,
              },
            }
          : null,
        progress,
        submissions: submissions.map((s: any) => ({
          id: s.id,
          comment: s.comment,
          submittedAt: s.submittedAt,
          checklistResponses: s.checklistResponses,
        })),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const startMission = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const task = await Task.findOne({ where: { id: req.params.taskId, organizationId: orgId } });
    if (!task) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Mission not found' } });
      return;
    }
    // Claim if unassigned
    if (!task.assignedUserId) {
      task.assignedUserId = req.user!.id;
    } else if (task.assignedUserId !== req.user!.id && !req.user?.isSuperAdmin && !req.tenant?.permissions?.includes('tasks.view_all')) {
      res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Cette mission est déjà prise par un autre opérateur' },
      });
      return;
    }
    if (!task.formProgress) {
      task.formProgress = {
        startedAt: new Date().toISOString(),
        currentPageIndex: 0,
        answers: {},
        completedPages: [],
      };
    }
    task.set('formProgress', task.formProgress);
    task.changed('formProgress', true);
    if (task.status === 'TODO' || task.status === 'SCHEDULED' || task.status === 'REJECTED') {
      task.status = 'IN_PROGRESS';
    }
    await task.save();
    res.json({ success: true, data: { progress: task.formProgress, status: task.status } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const abandonMission = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const task = await Task.findOne({ where: { id: req.params.taskId, organizationId: orgId } });
    if (!task) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Mission not found' } });
      return;
    }
    task.formProgress = null;
    if (task.status === 'IN_PROGRESS') task.status = 'TODO';
    await task.save();
    res.json({ success: true, data: { message: 'Mission abandoned' } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const saveMissionProgress = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const task = await Task.findOne({ where: { id: req.params.taskId, organizationId: orgId } });
    if (!task) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Mission not found' } });
      return;
    }
    const { answers, currentPageIndex, completedPages } = req.body;
    const prev = task.formProgress || {
      startedAt: new Date().toISOString(),
      currentPageIndex: 0,
      answers: {},
      completedPages: [],
    };
    const mergedAnswers = { ...(prev.answers || {}), ...(answers || {}) };
    task.formProgress = {
      ...prev,
      answers: mergedAnswers,
      currentPageIndex: currentPageIndex ?? prev.currentPageIndex,
      completedPages: completedPages ?? prev.completedPages,
      updatedAt: new Date().toISOString(),
    };
    // Sequelize JSON columns need explicit change flag
    task.set('formProgress', task.formProgress);
    task.changed('formProgress', true);
    if (task.status === 'TODO' || task.status === 'SCHEDULED') task.status = 'IN_PROGRESS';
    await task.save();
    res.json({ success: true, data: { progress: task.formProgress } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};


export const seedDemoForms = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const { ensureDemoFormTemplates } = await import('../database/seed');
    await ensureDemoFormTemplates(orgId);
    const forms = await FormTemplate.findAll({
      where: { organizationId: orgId },
      order: [['updatedAt', 'DESC']],
    });
    res.json({ success: true, data: forms, message: 'Démos RDTS chargées avec succès' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};