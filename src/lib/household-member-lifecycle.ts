export class HouseholdMemberIdentityConflict extends Error {
  constructor() {
    super('Household member identity needs review before this change.')
    this.name = 'HouseholdMemberIdentityConflict'
  }
}
