import {
  IsString,
  IsOptional,
  IsIn,
  IsBoolean,
  IsEmail,
  IsUUID,
  ValidateIf,
  MinLength,
  MaxLength,
} from 'class-validator';

export class UpdateUserDto {
  @IsOptional()
  @ValidateIf((_object,value)=>value!=='')
  @IsUUID()
  managerId?: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  username?: string;

  @IsOptional()
  @IsIn(['admin', 'manager', 'agent', 'sales_executive', 'extra_admin', 'counselor', 'telecaller', 'accountant'])
  role?: string;

  @IsOptional()
  @IsString()
  departmentId?: string;

  @IsOptional()
  @IsString()
  branchId?: string;

  @IsOptional()
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
