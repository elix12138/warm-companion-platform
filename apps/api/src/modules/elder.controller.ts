import { Body, Controller, Delete, Get, Inject, Param, Patch, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { ElderService } from "./elder.service.js";
import { IncidentService } from "./incident.service.js";

@Controller("elder")
export class ElderController {
  constructor(
    @Inject(ElderService) private readonly elder: ElderService,
    @Inject(IncidentService) private readonly incidents: IncidentService
  ) {}

  @Get("profiles") profiles(@CurrentUser() user: AuthenticatedUser) {
    return this.elder.listProfiles(user);
  }

  @Post("profiles") createProfile(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.elder.createProfile(user, body);
  }

  @Get("profiles/:id") profile(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.elder.getProfile(user, id);
  }

  @Patch("profiles/:id") patchProfile(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.elder.patchProfile(user, id, body);
  }

  @Post("profiles/:id/memberships") addMembership(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.elder.addMembership(user, id, body);
  }

  @Delete("profiles/:id/memberships/:membershipId") revokeMembership(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Param("membershipId") membershipId: string
  ) {
    return this.elder.revokeMembership(user, id, membershipId);
  }

  @Get("profiles/:id/consents") consents(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.elder.listConsents(user, id);
  }

  @Post("profiles/:id/consents") grantConsent(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.elder.grantConsent(user, id, body);
  }

  @Post("profiles/:id/contacts") addContact(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.elder.addContact(user, id, body);
  }

  @Delete("profiles/:id/contacts/:contactId") revokeContact(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Param("contactId") contactId: string
  ) {
    return this.elder.revokeContact(user, id, contactId);
  }

  @Get("profiles/:id/tasks") tasks(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.elder.listTasks(user, id);
  }

  @Post("profiles/:id/tasks/extract") extractTask(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.elder.extractTask(user, id, body);
  }

  @Post("speech/confirm") confirmTranscript(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.elder.confirmTranscript(user, body);
  }

  @Get("profiles/:id/incidents") listIncidents(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.incidents.list(user, id);
  }

  @Post("profiles/:id/incidents/candidates") createCandidate(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.incidents.createCandidate(user, { ...(body as Record<string, unknown>), careProfileId: id });
  }

  @Post("profiles/:id/help") requestHelp(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.incidents.requestHelp(user, id);
  }

  @Post("incidents/:id/respond") respond(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.incidents.respond(user, id, body);
  }
}
