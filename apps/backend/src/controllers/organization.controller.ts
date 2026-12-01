import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { Organization, Membership, User, Role, Region, Store, Team, Permission } from '../models';
import { geocodeCanadaAddress } from '../services/geocode.service';
import { createOrganizationSchema, createStoreSchema, createTeamSchema, inviteEmployeeSchema } from '@yoobic/validation';

export const listOrganizations = async (req: Request, res: Response): Promise<void> => {
  try {
    if (req.user?.isSuperAdmin) {
      const orgs = await Organization.findAll();
      res.json({ success: true, data: orgs });
      return;
    }

    const memberships = await Membership.findAll({
      where: { userId: req.user!.id, status: 'ACTIVE' },
      include: [{ model: Organization, as: 'organization' }],
    });

    const orgs = memberships.map((m) => (m as any).organization);
    res.json({ success: true, data: orgs });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const createOrganization = async (req: Request, res: Response): Promise<void> => {
  try {
    // Enterprise model: only platform Super Admin creates organizations
    if (!req.user?.isSuperAdmin) {
      res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Only a platform Super Admin can create organizations',
        },
      });
      return;
    }

    const parseResult = createOrganizationSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', details: parseResult.error.format() } });
      return;
    }

    const data = parseResult.data as any;
    const managerEmail = (req.body.managerEmail as string | undefined)?.trim().toLowerCase();
    const managerFirstName = (req.body.managerFirstName as string | undefined)?.trim() || 'Responsable';
    const managerLastName = (req.body.managerLastName as string | undefined)?.trim() || 'Organisation';
    const managerPassword = (req.body.managerPassword as string | undefined) || 'Password123!';

    const baseSlug =
      data.slug ||
      String(data.name || 'org')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

    const org = await Organization.create({
      name: data.name,
      slug: `${baseSlug}-${Math.floor(1000 + Math.random() * 9000)}`,
      description: data.description || null,
      timezone: data.timezone || 'America/Toronto',
      defaultLanguage: data.defaultLanguage || 'fr',
      currency: data.currency || 'CAD',
      status: 'ACTIVE',
      subscriptionPlan: data.subscriptionPlan || 'ENTERPRISE',
      subscriptionStatus: 'ACTIVE',
    } as any);

    // Bootstrap roles for the tenant
    const managerRole = await Role.create({
      organizationId: org.id,
      name: 'Responsable organisation',
      code: 'ORG_MANAGER',
      isSystem: true,
    });

    const employeeRole = await Role.create({
      organizationId: org.id,
      name: 'Opérateur terrain',
      code: 'EMPLOYEE',
      isSystem: true,
    });

    const managerPerms = [
      '*',
      'tasks.create', 'tasks.read', 'tasks.update', 'tasks.delete', 'tasks.validate', 'tasks.view_all', 'tasks.manage',
      'employees.manage', 'stores.manage', 'org.settings.manage',
      'audits.create', 'audits.execute',
      'announcements.publish', 'announcements.read',
      'courses.manage', 'courses.view',
    ];
    const employeePerms = ['tasks.read', 'tasks.update', 'announcements.read', 'courses.view'];

    for (const code of managerPerms) {
      const [perm] = await Permission.findOrCreate({
        where: { code },
        defaults: { code, name: code, category: code.split('.')[0] || 'general' },
      });
      await (managerRole as any).addPermission(perm);
    }
    for (const code of employeePerms) {
      const [perm] = await Permission.findOrCreate({
        where: { code },
        defaults: { code, name: code, category: code.split('.')[0] || 'general' },
      });
      await (employeeRole as any).addPermission(perm);
    }

    let managerUser: any = null;
    let managerMembership: any = null;

    if (managerEmail) {
      managerUser = await User.findOne({ where: { email: managerEmail } });
      if (!managerUser) {
        const passwordHash = await bcrypt.hash(managerPassword, 12);
        managerUser = await User.create({
          email: managerEmail,
          passwordHash,
          firstName: managerFirstName,
          lastName: managerLastName,
          isActive: true,
          isSuperAdmin: false,
        });
      }

      managerMembership = await Membership.create({
        userId: managerUser.id,
        organizationId: org.id,
        roleId: managerRole.id,
        status: 'ACTIVE',
        jobTitle: 'Responsable organisation',
        joinedAt: new Date(),
      });
    }

    res.status(201).json({
      success: true,
      data: {
        organization: org,
        roles: [
          { code: 'ORG_MANAGER', id: managerRole.id },
          { code: 'EMPLOYEE', id: employeeRole.id },
        ],
        manager: managerUser
          ? {
              id: managerUser.id,
              email: managerUser.email,
              firstName: managerUser.firstName,
              lastName: managerUser.lastName,
              membershipId: managerMembership?.id,
            }
          : null,
        note:
          managerEmail
            ? 'Organization created. Manager account linked as ORG_MANAGER (password Password123! if newly created).'
            : 'Organization created. Invite a manager via employees.manage / invite endpoint.',
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const getOrganization = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.params.id || req.tenant?.organizationId;

    // P0 security fix: non-super-admins can only read orgs they belong to
    if (!req.user?.isSuperAdmin) {
      const membership = await Membership.findOne({
        where: { userId: req.user!.id, organizationId: orgId, status: 'ACTIVE' },
      });
      if (!membership) {
        res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this organization' } });
        return;
      }
    }

    const org = await Organization.findByPk(orgId);
    if (!org) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Organization not found' } });
      return;
    }
    res.json({ success: true, data: org });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

// Hierarchy: Regions, Stores, Teams
export const getHierarchy = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const regions = await Region.findAll({
      where: { organizationId: orgId },
      include: [
        {
          model: Store,
          as: 'stores',
          include: [{ model: Team, as: 'teams' }],
        },
      ],
    });
    res.json({ success: true, data: regions });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const createRegion = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const { name, code } = req.body;
    if (!name || !code) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Name and code are required' } });
      return;
    }
    const region = await Region.create({ organizationId: orgId, name, code });
    res.status(201).json({ success: true, data: region });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const createStore = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantOrgId = req.tenant!.organizationId;
    const parse = createStoreSchema.safeParse(req.body);
    if (!parse.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', details: parse.error.format() } });
      return;
    }
    // Super Admin can choose target organization; others always use their tenant org
    const isSuper = !!(req as any).user?.isSuperAdmin;
    let targetOrgId = tenantOrgId;
    if (isSuper && parse.data.organizationId) {
      const org = await Organization.findByPk(parse.data.organizationId);
      if (!org) {
        res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Organisation introuvable' } });
        return;
      }
      targetOrgId = parse.data.organizationId;
    }
    const { organizationId: _ignored, ...storeFields } = parse.data as any;
    let payload: any = { ...storeFields, organizationId: targetOrgId };
    // Auto-geocode Canada address if GPS missing
    if ((payload.latitude == null || payload.longitude == null) && (payload.address || payload.postalCode || payload.city)) {
      try {
        const geo = await geocodeCanadaAddress({
          address: payload.address,
          city: payload.city,
          province: payload.province,
          postalCode: payload.postalCode,
          country: payload.country || 'Canada',
        });
        if (geo) {
          payload.latitude = payload.latitude ?? geo.latitude;
          payload.longitude = payload.longitude ?? geo.longitude;
          if (!payload.city && geo.city) payload.city = geo.city;
          if (!payload.province && geo.province) payload.province = geo.province;
          if (!payload.postalCode && geo.postalCode) payload.postalCode = geo.postalCode;
        }
      } catch (e) {
        console.warn('[createStore] geocode failed', e);
      }
    }
    const store = await Store.create(payload as any);
    res.status(201).json({ success: true, data: store });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const getStores = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantOrgId = req.tenant!.organizationId;
    const isSuper = !!(req as any).user?.isSuperAdmin;
    const filterOrg = typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined;
    const orgId = isSuper && filterOrg ? filterOrg : tenantOrgId;
    const stores = await Store.findAll({
      where: { organizationId: orgId },
      include: [
        { model: Team, as: 'teams' },
        { model: Organization, as: 'organization', attributes: ['id', 'name', 'slug'] },
      ],
    });
    res.json({ success: true, data: stores });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const createTeam = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const parse = createTeamSchema.safeParse(req.body);
    if (!parse.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', details: parse.error.format() } });
      return;
    }
    const team = await Team.create({
      ...parse.data,
      organizationId: orgId,
    } as any);
    res.status(201).json({ success: true, data: team });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

// Employee Management
export const getEmployees = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const memberships = await Membership.findAll({
      where: { organizationId: orgId },
      include: [
        { model: User, as: 'user', attributes: ['id', 'email', 'firstName', 'lastName', 'avatarUrl', 'isActive'] },
        { model: Role, as: 'role' },
        { model: Store, as: 'store' },
        { model: Team, as: 'team' },
      ],
    });
    res.json({ success: true, data: memberships });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const inviteEmployee = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const parse = inviteEmployeeSchema.safeParse(req.body);
    if (!parse.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', details: parse.error.format() } });
      return;
    }

    const { email, firstName, lastName, roleCode, storeId, teamId, jobTitle, employeeNumber } = parse.data;

    let user = await User.findOne({ where: { email } });
    if (!user) {
      const tempPasswordHash = await bcrypt.hash('Welcome123!', 10);
      user = await User.create({
        email,
        firstName,
        lastName,
        passwordHash: tempPasswordHash,
        isActive: true,
      });
    }

    // Find or create role
    let role = await Role.findOne({ where: { organizationId: orgId, code: roleCode } });
    if (!role) {
      role = await Role.create({
        organizationId: orgId,
        code: roleCode,
        name: roleCode.replace(/_/g, ' '),
      });
    }

    const existingMembership = await Membership.findOne({
      where: { userId: user.id, organizationId: orgId },
    });

    if (existingMembership) {
      res.status(409).json({ success: false, error: { code: 'MEMBERSHIP_EXISTS', message: 'Employee is already a member' } });
      return;
    }

    const membership = await Membership.create({
      userId: user.id,
      organizationId: orgId,
      roleId: role.id,
      storeId: storeId || null,
      teamId: teamId || null,
      jobTitle: jobTitle || null,
      employeeNumber: employeeNumber || null,
      status: 'ACTIVE',
      joinedAt: new Date(),
    });

    res.status(201).json({ success: true, data: membership });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const updateOrganization = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const org = await Organization.findByPk(orgId);
    if (!org) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Organization not found' } }); return; }
    const { name, logoUrl, timezone, defaultLanguage, currency } = req.body;
    await org.update({ name, logoUrl, timezone, defaultLanguage, currency });
    res.json({ success: true, data: org });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const listRegions = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const regions = await Region.findAll({ where: { organizationId: orgId }, order: [['name', 'ASC']] });
    res.json({ success: true, data: regions });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const updateRegion = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const region = await Region.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!region) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Region not found' } }); return; }
    await region.update(req.body);
    res.json({ success: true, data: region });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const deleteRegion = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const region = await Region.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!region) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Region not found' } }); return; }
    await region.destroy();
    res.json({ success: true, data: { message: 'Region deleted' } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const getStore = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const store = await Store.findOne({ where: { id: req.params.id, organizationId: orgId }, include: [{ model: Team, as: 'teams' }] });
    if (!store) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store not found' } }); return; }
    res.json({ success: true, data: store });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const updateStore = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantOrgId = req.tenant!.organizationId;
    const isSuper = !!(req as any).user?.isSuperAdmin;
    const store = await Store.findOne({
      where: isSuper ? { id: req.params.id } : { id: req.params.id, organizationId: tenantOrgId },
    });
    if (!store) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store not found' } }); return; }
    const body = { ...req.body };
    if (!isSuper) {
      delete body.organizationId; // non-super cannot move store to another org
    } else if (body.organizationId) {
      const org = await Organization.findByPk(body.organizationId);
      if (!org) {
        res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Organisation introuvable' } });
        return;
      }
    }
    await store.update(body);
    res.json({ success: true, data: store });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const deleteStore = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const store = await Store.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!store) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store not found' } }); return; }
    await store.destroy();
    res.json({ success: true, data: { message: 'Store deleted' } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const listTeams = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const { storeId } = req.query;
    const where: any = { organizationId: orgId };
    if (storeId) where.storeId = storeId;
    const teams = await Team.findAll({ where, order: [['name', 'ASC']] });
    res.json({ success: true, data: teams });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const updateTeam = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const team = await Team.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!team) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Team not found' } }); return; }
    await team.update(req.body);
    res.json({ success: true, data: team });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const deleteTeam = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const team = await Team.findOne({ where: { id: req.params.id, organizationId: orgId } });
    if (!team) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Team not found' } }); return; }
    await team.destroy();
    res.json({ success: true, data: { message: 'Team deleted' } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const updateEmployee = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const membership = await Membership.findOne({ where: { id: req.params.membershipId, organizationId: orgId } });
    if (!membership) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Membership not found' } }); return; }
    const { roleId, storeId, teamId, jobTitle, status } = req.body;
    await membership.update({ roleId, storeId, teamId, jobTitle, status });
    res.json({ success: true, data: membership });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const removeEmployee = async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.tenant!.organizationId;
    const membership = await Membership.findOne({ where: { id: req.params.membershipId, organizationId: orgId } });
    if (!membership) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Membership not found' } }); return; }
    membership.status = 'DEACTIVATED';
    await membership.save();
    res.json({ success: true, data: { message: 'Employee removed from organization' } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const getPlatformStats = async (req: Request, res: Response): Promise<void> => {
  try {
    const totalOrgs = await Organization.count();
    const activeOrgs = await Organization.count({ where: { status: 'ACTIVE' } });
    const totalUsers = await User.count();
    res.json({ success: true, data: { totalOrgs, activeOrgs, suspendedOrgs: totalOrgs - activeOrgs, totalUsers } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const suspendOrganization = async (req: Request, res: Response): Promise<void> => {
  try {
    const org = await Organization.findByPk(req.params.id);
    if (!org) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Organization not found' } }); return; }
    org.status = 'SUSPENDED';
    await org.save();
    res.json({ success: true, data: org });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const activateOrganization = async (req: Request, res: Response): Promise<void> => {
  try {
    const org = await Organization.findByPk(req.params.id);
    if (!org) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Organization not found' } }); return; }
    org.status = 'ACTIVE';
    await org.save();
    res.json({ success: true, data: org });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};

export const geocodeAddress = async (req: Request, res: Response): Promise<void> => {
  try {
    const { address, city, province, postalCode, country, q } = req.body || {};
    const result = await geocodeCanadaAddress({
      address,
      city,
      province,
      postalCode,
      country: country || 'Canada',
      freeText: q,
    });
    if (!result) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Adresse introuvable au Canada. Vérifiez le code postal et la rue.' },
      });
      return;
    }
    res.json({ success: true, data: result });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: error.message } });
  }
};
